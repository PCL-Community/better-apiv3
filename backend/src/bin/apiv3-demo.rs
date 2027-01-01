use apiv3::console::demo;
use tokio::net::{TcpListener, UnixStream};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    match std::env::args().nth(1).as_deref() {
        Some("console") => demo::start().await,
        Some("enroll") => {
            println!("{}", demo::enroll().await?);
            Ok(())
        }
        Some("gateway") => {
            let listener = TcpListener::bind("0.0.0.0:3400").await?;

            loop {
                let (mut client, _) = listener.accept().await?;

                tokio::spawn(async move {
                    if let Ok(mut stream) = UnixStream::connect(demo::SOCKET).await {
                        let _ = tokio::io::copy_bidirectional(&mut client, &mut stream).await;
                    }
                });
            }
        }
        _ => anyhow::bail!("Usage: apiv3-demo console|gateway|enroll"),
    }
}
