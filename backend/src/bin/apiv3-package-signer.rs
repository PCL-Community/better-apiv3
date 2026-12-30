#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    apiv3::signer::packages::command(&args.iter().map(String::as_str).collect::<Vec<_>>()).await
}
