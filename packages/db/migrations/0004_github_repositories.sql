-- from: 1d2d517b8b8070d278466890012851f5dcda36ba55af0d84b67ab3bc712599ff
-- to: a2af993c430ea94944186a8e708b3002e448513c9d9437f57181beddbbd50a86
-- The repositories the GitHub connections reached when GitHub was last
-- asked, so Add a Floor shows them at once. None are saved yet: the first
-- time Floor Settings is opened saves them.

CREATE TABLE "github_repositories" (
	"id" bigint PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"default_branch" text NOT NULL,
	"private" boolean NOT NULL,
	"html_url" text NOT NULL
);
