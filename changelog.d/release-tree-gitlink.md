---
bump: patch
---
### Fixed
- (server) Rollout of v0.226.2 refused twice by prod-jump (« rapport fait sur un autre contenu (arbre 1ea0d146a2, attendu 36d69e1c8a) »): the tag recorded a gitlink (an agent worktree under the checkout) and the release copy computed its tree from an empty index (in a linked worktree `.git` is a file), which drops every gitlink. `worktreeTree` (delivery-gate) now starts from the checkout's real index (`git rev-parse --git-path index`), so the copy's tree is the tag's tree.
- (server) The automatic commit of `verify-job.mjs` refuses a nested git repository (`nestedRepos`, gitlink 160000) and names it, instead of recording it as 0.226.2 did.
