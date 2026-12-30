## Pull Requests & Versioning

Before creating or updating a Pull Request in this repository:
1. Check whether `version` in `package.json` has already changed compared to `origin/main`.
2. If it has not changed, bump the version according to the change (unless the user specifies otherwise):
   - Bug fix / small adjustment: `npm version patch --no-git-tag-version`
   - New feature: `npm version minor --no-git-tag-version`
   - Breaking / major change: `npm version major --no-git-tag-version`
3. Include both `package.json` and `package-lock.json` in the PR branch commit.
4. Run `npm run build` to verify the build succeeds, and mention the new version in the PR description.
