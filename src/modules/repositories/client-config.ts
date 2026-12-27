export function repositorySource(
    publicBase: string,
    channel: string,
    format: "apt" | "rpm",
    aptComponent: string,
) {
    const project = publicBase.split("/").slice(-2).join("-");
    const id = `better-apiv3-${project}`;
    return {
        baseUrl: `${publicBase}/${format === "apt"
            ? "deb"
            : "rpm"}`,
        channel,
        component: format === "apt"
            ? aptComponent
            : null,
        repoId: format === "rpm"
            ? `${id}-${channel}`
            : null,
        keyring: `/etc/apt/keyrings/${id}.gpg`,
    };
}
