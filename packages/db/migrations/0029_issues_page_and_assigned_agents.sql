-- from: cc954aae9c1b912b80088bfe9384e4c0a93c0dda828fbf92d29cab60ca92ed78
-- to: 4607d06658ed7ccb68e1c20b06c1072ed9f2077f79ab9f1459d02b577bac9a77
-- The Issues page (its PRD, #287, #291): AI Office's own copy of each Floor's
-- issues with how far they have been read, and the Agent the Owner chose for
-- an issue. All start empty: the issues are read from GitHub at the next
-- start, and no Agent has been chosen for any yet.

CREATE TABLE "assigned_agents" (
  "floor_id" text NOT NULL,
  "issue" integer NOT NULL,
  "stage" text NOT NULL,
  "turn_role" text DEFAULT '' NOT NULL,
  "agent_id" text NOT NULL,
  "chosen_at" timestamp with time zone NOT NULL,
  CONSTRAINT "assigned_agents_floor_id_issue_stage_turn_role_pk" PRIMARY KEY("floor_id","issue","stage","turn_role"),
  CONSTRAINT "assigned_agents_issue" CHECK ("assigned_agents"."issue" > 0),
  CONSTRAINT "assigned_agents_stage" CHECK ("assigned_agents"."stage" IN ('work', 'qa', 'docs'))
);
CREATE TABLE "floor_issue_reads" (
  "floor_id" text PRIMARY KEY NOT NULL,
  "read_at" timestamp with time zone NOT NULL,
  "all_read_at" timestamp with time zone NOT NULL
);
CREATE TABLE "floor_issues" (
  "floor_id" text NOT NULL,
  "issue" integer NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "url" text NOT NULL,
  "state" text NOT NULL,
  "labels" text[] NOT NULL,
  "author" text NOT NULL,
  "outside" boolean NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "changed_at" timestamp with time zone NOT NULL,
  "words" "tsvector" NOT NULL,
  CONSTRAINT "floor_issues_floor_id_issue_pk" PRIMARY KEY("floor_id","issue"),
  CONSTRAINT "floor_issues_issue" CHECK ("floor_issues"."issue" > 0),
  CONSTRAINT "floor_issues_state" CHECK ("floor_issues"."state" IN ('open', 'closed'))
);
ALTER TABLE "assigned_agents" ADD CONSTRAINT "assigned_agents_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "floor_issue_reads" ADD CONSTRAINT "floor_issue_reads_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "floor_issues" ADD CONSTRAINT "floor_issues_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "assigned_agents_agent_idx" ON "assigned_agents" USING btree ("agent_id");
CREATE INDEX "floor_issues_words_idx" ON "floor_issues" USING gin ("words");
