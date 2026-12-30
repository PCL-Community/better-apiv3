use super::{Result, invalid, unavailable};
use crate::{
    http::ApiError,
    storage::{self, Object, Store},
};
use axum::body::Body;
use std::{
    net::{IpAddr, SocketAddr},
    process::Stdio,
    time::Duration,
};
use tokio::{fs::File, io::AsyncWriteExt, process::Command};
use tokio_util::io::ReaderStream;
use url::Url;
use uuid::Uuid;

pub(super) fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();

            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && !(a == 192 && (b == 0 || (b == 88 && c == 99)))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x4000).contains(&a)
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && a != 0x2002
                && (a & 0xfff0) != 0x3ff0
        }
    }
}

fn port(url: &Url) -> u16 {
    url.port().unwrap_or_else(|| match url.scheme() {
        "sftp" => 22,
        "ftps" => 21,
        _ => 443,
    })
}

async fn resolve(url: &Url) -> Result<SocketAddr> {
    let host = url.host_str().ok_or_else(invalid)?;

    #[cfg(test)]
    if host == "mirror-fixture.test" && std::env::var_os("APIV3_TEST_MIRROR_CA").is_some() {
        return Ok(([127, 0, 0, 1], port(url)).into());
    }

    let addrs: Vec<SocketAddr> = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::lookup_host((host, port(url))),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?
    .collect();

    if addrs.iter().any(|a| !public(a.ip())) {
        return Err(ApiError::new(
            400,
            "MIRROR_HOST_BLOCKED",
            "镜像地址必须能从公网访问",
        ));
    }

    addrs.first().copied().ok_or_else(unavailable)
}

async fn https(url: &Url, timeout: u64) -> Result<reqwest::Client> {
    let host = url.host_str().ok_or_else(invalid)?;

    let builder = reqwest::Client::builder()
        .no_proxy()
        .https_only(true)
        .resolve(host, resolve(url).await?)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(60))
        .timeout(Duration::from_secs(timeout));

    #[cfg(test)]
    let builder = if host == "mirror-fixture.test" {
        let ca = std::fs::read(std::env::var("APIV3_TEST_MIRROR_CA").map_err(|_| unavailable())?)
            .map_err(|_| unavailable())?;
        let cert = reqwest::Certificate::from_pem(&ca).map_err(|_| unavailable())?;
        builder.tls_certs_only([cert])
    } else {
        builder
    };

    builder.build().map_err(|_| unavailable())
}

pub(super) async fn probe(url: &Url) -> Result<u16> {
    Ok(https(url, 5)
        .await?
        .head(url.clone())
        .send()
        .await
        .map_err(|_| ApiError::new(503, "MIRROR_PROBE_FAILED", "无法连接到镜像"))?
        .status()
        .as_u16())
}

pub(super) async fn verify(public: &Url, obj: &Object, timeout: u64) -> Result<()> {
    let path = format!("{}/{}", public.as_str().trim_end_matches('/'), obj.key());

    let response = https(public, timeout)
        .await?
        .get(path)
        .header("Accept-Encoding", "identity")
        .send()
        .await
        .map_err(|_| unavailable())?;

    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|n| n != obj.bytes as u64)
    {
        return Err(unavailable());
    }

    storage::verify(Body::from_stream(response.bytes_stream()), obj, None, 60).await
}

pub(super) struct Remote<'a> {
    endpoint: &'a Url,
    credentials: &'a str,
    host_key: Option<&'a str>,
    address: SocketAddr,
    deadline: u64,
}

impl<'a> Remote<'a> {
    pub(super) async fn new(
        endpoint: &'a Url,
        host_key: Option<&'a str>,
        credentials: &'a str,
        deadline: u64,
    ) -> Result<Self> {
        Ok(Self {
            endpoint,
            credentials,
            host_key,
            address: resolve(endpoint).await?,
            deadline,
        })
    }

    fn ftps(&self) -> bool {
        self.endpoint.scheme() == "ftps"
    }

    fn url(&self, path: &str) -> String {
        let protocol = if self.ftps() { "ftp" } else { "sftp" };
        let host = self.endpoint.host_str().unwrap();
        let abs = if self.ftps() { "/" } else { "" };
        format!("{protocol}://{host}:{}{abs}{path}", self.address.port())
    }

    async fn run(&self, args: &[&str], read: Option<&Object>) -> Result<()> {
        let host = self.endpoint.host_str().ok_or_else(invalid)?;
        let ip = match self.address.ip() {
            IpAddr::V4(v) => v.to_string(),
            IpAddr::V6(v) => format!("[{v}]"),
        };

        let mut command = Command::new("curl");

        command.env_clear().args([
            "--disable",
            "--silent",
            "--fail",
            "--config",
            "-",
            "--noproxy",
            "*",
            "--proto",
            "=sftp,ftp",
            "--resolve",
            &format!("{host}:{}:{ip}", self.address.port()),
            "--connect-timeout",
            "10",
            "--max-time",
            &self.deadline.to_string(),
        ]);

        if self.ftps() {
            command.args(["--ssl-reqd", "--ftp-skip-pasv-ip"]);

            #[cfg(test)]
            if host == "mirror-fixture.test" {
                command
                    .arg("--cacert")
                    .arg(std::env::var("APIV3_TEST_MIRROR_CA").map_err(|_| unavailable())?);
            }
        } else {
            command.args(["--hostpubsha256", self.host_key.ok_or_else(invalid)?]);
        }

        let mut child = command
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stderr(Stdio::null())
            .stdout(if read.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .spawn()
            .map_err(|_| unavailable())?;
        let escaped = self.credentials.replace('\\', "\\\\").replace('"', "\\\"");
        let mut input = child.stdin.take().ok_or_else(unavailable)?;
        input
            .write_all(format!("user = \"{escaped}\"\n").as_bytes())
            .await
            .map_err(|_| unavailable())?;
        drop(input);

        if let Some(object) = read {
            let pipe = child.stdout.take().ok_or_else(unavailable)?;
            storage::verify(Body::from_stream(ReaderStream::new(pipe)), object, None, 60).await?;
        }

        if !child.wait().await.map_err(|_| unavailable())?.success() {
            return Err(unavailable());
        }

        Ok(())
    }

    async fn remote_matches(&self, path: &str, object: &Object) -> Result<()> {
        self.run(&[&self.url(path)], Some(object)).await
    }

    async fn rename(&self, from: &str, to: &str) -> Result<()> {
        let url = self.url(to);

        if self.ftps() {
            self.run(
                &[
                    "--quote",
                    &format!("RNFR {from}"),
                    "--quote",
                    &format!("RNTO {to}"),
                    "--head",
                    &url,
                ],
                None,
            )
            .await
        } else {
            self.run(
                &["--quote", &format!("rename {from} {to}"), "--head", &url],
                None,
            )
            .await
        }
    }

    pub(super) async fn upload(
        &self,
        obj: &Object,
        store: &Store,
        before_rename: impl Future<Output = Result<()>>,
    ) -> Result<()> {
        let dest = format!(
            "{}/{}",
            self.endpoint.path().trim_end_matches('/'),
            obj.key()
        );

        if self.remote_matches(&dest, obj).await.is_ok() {
            return Ok(());
        }

        let temp = format!("{dest}.tmp-{}", Uuid::new_v4().simple());
        let local = tempfile::NamedTempFile::new().map_err(|_| unavailable())?;
        let mut file = File::from_std(local.reopen().map_err(|_| unavailable())?);
        store.download(obj, &mut file).await?;
        drop(file);

        let result = async {
            self.run(
                &[
                    "--ftp-create-dirs",
                    "--upload-file",
                    local.path().to_str().ok_or_else(unavailable)?,
                    &self.url(&temp),
                ],
                None,
            )
            .await?;

            self.remote_matches(&temp, obj).await?;
            before_rename.await?;

            if self.rename(&temp, &dest).await.is_err() {
                self.remote_matches(&dest, obj).await?;
            }

            Ok(())
        }
        .await;

        if result.is_err() {
            let verb = if self.ftps() { "DELE" } else { "rm" };

            let _ = self
                .run(
                    &[
                        "--quote",
                        &format!("{verb} {temp}"),
                        "--head",
                        &self.url("/"),
                    ],
                    None,
                )
                .await;
        }

        result
    }
}
