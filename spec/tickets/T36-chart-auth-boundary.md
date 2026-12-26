# T36 Helm chart: protect the identity headers
T32 trusts headers, so only the authenticating proxy may be able to set them.
- NetworkPolicy: the server accepts traffic only from the web pods, and the web pods only from the ingress controller (configurable selector).
- Chart values for the identity header settings and the sign-out address, off by default.
- Document that the cluster's network plugin must enforce NetworkPolicy, and that the ingress must strip or overwrite client-supplied identity headers, on every route to the app.
- Note that non-browser clients of the public API are stopped by forward auth, and document the choice.
- Gate: `helm lint` and `helm template | kubeconform`; a rendered-manifest check for the policies.
