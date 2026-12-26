# NoSignal

## Git: Claude handles it

- After every completed change, automatically commit and push to `origin main`. Don't ask first.
- Work directly on `main`. No feature branches or pull requests unless asked.
- Claude handles all git work (pulling, conflicts, ignore files). Explain anything git-related in plain language.
- Before committing, check what is being included. Never commit secrets (`.env`, API keys, passwords, signing certificates) or build output; add them to `.gitignore`.
- If a push is rejected, pull and merge the remote changes, then push again. Never force-push, rewrite history, or discard work without asking first.
- If a commit or push fails, say so clearly.
