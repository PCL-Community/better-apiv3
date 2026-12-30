use apiv3::github::Github;
use std::collections::HashMap;
use url::Url;

#[test]
fn browser_authorization_uses_pkce_and_never_sends_a_secret() {
    let callback = Url::parse("https://console.example/control/callback").unwrap();
    let provider = Github::new("client".into(), "secret".into(), callback.clone()).unwrap();
    let url = provider.authorize("state+a&b", "challenge");

    assert_eq!(url.origin().ascii_serialization(), "https://github.com");
    assert_eq!(url.path(), "/login/oauth/authorize");

    let params = url.query_pairs().into_owned().collect::<HashMap<_, _>>();
    assert_eq!(params["state"], "state+a&b");
    assert_eq!(params["redirect_uri"], callback.as_str());
    assert_eq!(params["scope"], "read:org");
    assert_eq!(params["client_id"], "client");
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["code_challenge"], "challenge");
    assert!(!params.contains_key("client_secret"));
}

#[test]
fn callback_requires_tls_except_for_local_development() {
    for invalid in [
        "http://console.example/",
        "https://user@console.example/",
        "https://console.example/#fragment",
    ] {
        assert!(
            Github::new(
                "client".into(),
                "secret".into(),
                Url::parse(invalid).unwrap()
            )
            .is_err()
        );
    }

    assert!(
        Github::new(
            "client".into(),
            "secret".into(),
            Url::parse("http://127.0.0.1:3000/control/callback").unwrap()
        )
        .is_ok()
    );
}
