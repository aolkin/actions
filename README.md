# actions

GitHub Actions shared by my repositories.

## secret-broker

Trades a job's GitHub OIDC token for the credentials its policy allows, and revokes the short-lived ones when the job ends.

```yaml
permissions:
  contents: read
  id-token: write
steps:
  # ...
  - uses: aolkin/actions/secret-broker@main
    id: secrets
    with:
      url: https://secret-broker-issuer.<subdomain>.workers.dev
      project: my-app
  - run: npx cf deploy --secrets-file "$SECRETS_FILE"
    env:
      SECRETS_FILE: ${{ steps.secrets.outputs.secrets-file }}
```

Put it right before the deploy: every later step can read the environment variables it sets. Drop `--secrets-file` if the policy has no `secrets`.
