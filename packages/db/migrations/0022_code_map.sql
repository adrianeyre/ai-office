-- from: e87ee4869b8f8364a24a2b9786847aa618e0629462ec1edd051ffcca378348ac
-- to: d55fc7e6cb4548efe1e822bc0bdb480777ae4b9bc262d6d380b28870be3580ad
-- The Code Map (PRD "Code Map", #242): the commits mapped, what each file
-- declares, imports and uses, and which commit last changed a symbol. No
-- existing row changes: each Floor is mapped as AI Office starts.

CREATE TABLE "code_map_changes" (
  "floor_id" text NOT NULL,
  "path" text NOT NULL,
  "name" text NOT NULL,
  "commit" text NOT NULL,
  "changed_at" timestamp with time zone NOT NULL,
  CONSTRAINT "code_map_changes_floor_id_path_name_pk" PRIMARY KEY("floor_id","path","name")
);
CREATE TABLE "code_map_commits" (
  "floor_id" text NOT NULL,
  "commit" text NOT NULL,
  "is_default" boolean NOT NULL,
  "files" jsonb NOT NULL,
  "left_out" integer NOT NULL,
  "mapped_at" timestamp with time zone NOT NULL,
  CONSTRAINT "code_map_commits_floor_id_commit_pk" PRIMARY KEY("floor_id","commit"),
  CONSTRAINT "code_map_commits_left_out" CHECK ("code_map_commits"."left_out" >= 0)
);
CREATE TABLE "code_map_files" (
  "floor_id" text NOT NULL,
  "blob" text NOT NULL,
  "dialect" text NOT NULL,
  "version" integer NOT NULL,
  "ties" jsonb NOT NULL,
  "uses" jsonb NOT NULL,
  "added_at" timestamp with time zone NOT NULL,
  CONSTRAINT "code_map_files_floor_id_blob_dialect_version_pk" PRIMARY KEY("floor_id","blob","dialect","version")
);

ALTER TABLE "code_map_changes" ADD CONSTRAINT "code_map_changes_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "code_map_commits" ADD CONSTRAINT "code_map_commits_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "code_map_files" ADD CONSTRAINT "code_map_files_floor_id_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "code_map_commits_default" ON "code_map_commits" USING btree ("floor_id") WHERE "code_map_commits"."is_default";
