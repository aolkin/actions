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

Put it right before the deploy: every later step can read the environment variables it sets.

It uses the policy named after the repository, from the issuer at `secret-broker-issuer.<repository owner>-auth.workers.dev`. Set `project` or `url` under `with` to use another.

If the policy has `secrets`, they're in a file instead. Only then does the step need an `id`, to get the file's path:

```yaml
  - uses: aolkin/actions/secret-broker@main
    id: secrets
  - run: npx cf deploy --secrets-file "$SECRETS_FILE"
    env:
      SECRETS_FILE: ${{ steps.secrets.outputs.secrets-file }}
```
