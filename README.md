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
  - run: npx cf deploy
```

The policy decides which environment variables it sets, such as the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` that `cf deploy` needs. Put it right before the deploy, because every later step can read them.

It uses the policy named after the repository, from the issuer at `secret-broker-issuer.<repository owner>-auth.workers.dev`. Set `policy` or `url` under `with` to use another.

If the policy has `secrets`, they're in a file instead. Only then does the step need an `id`, to get the file's path:

```yaml
  - uses: aolkin/actions/secret-broker@main
    id: secrets
  - run: npx cf deploy --secrets-file "$SECRETS_FILE"
    env:
      SECRETS_FILE: ${{ steps.secrets.outputs.secrets-file }}
```

The step fails if a secret still holds the placeholder that secret-broker's MCP server put in Bitwarden. Set `allow_placeholders: true` under `with` to deploy anyway, with a warning. A placeholder then replaces whatever value the Worker has.
