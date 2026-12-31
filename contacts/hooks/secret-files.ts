/** Paths that commonly hold secrets. Matches a file or any folder above it. */
export const SECRET_PATH = new RegExp("(?:^|/)(?:" + [
  String.raw`\.env(?!\.(?:example|sample|template)$)[^/]*`, String.raw`[^/]*\.env`, String.raw`env\.local`, String.raw`\.dev\.vars[^/]*`,
  String.raw`\.(?:npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials|git|ssh|aws|azure|docker|kube|gnupg)`, "gcloud", "kubeconfig",
  "id_(?:rsa|dsa|ecdsa|ed25519)[^/]*", String.raw`[^/]*\.(?:pem|key|p12|pfx|jks|keystore|kdbx)(?:\.(?:bak|old|orig))?`,
  String.raw`[^/]*\.tf(?:vars|state)(?:\.[^/]*)?`, "credentials[^/]*", String.raw`private[-_]?key[^/]*`, String.raw`service[-_]?account[^/]*\.json`, String.raw`auth\.json`,
  String.raw`secrets?(?:\.(?:json|ya?ml|toml|ini|txt))?`, String.raw`\.mcp\.json`, String.raw`\.cursor/mcp\.json`, String.raw`\.yarnrc\.yml`,
  String.raw`\.claude[^/]*/(?:settings\.local\.json|\.credentials\.json|plugins/store)`, String.raw`\.claude\.json`, String.raw`\.shipgang-(?:machines|contacts)`, String.raw`\.config`,
].join("|") + ")(?:/|$)", "i");
