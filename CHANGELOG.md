## [2.23.0](https://github.com/adrianeyre/ai-office/compare/v2.22.0...v2.23.0) (2026-12-29)

### Features

* Every dropdown is the app's own, not the browser's ([ffa8778](https://github.com/adrianeyre/ai-office/commit/ffa8778410e3fd2c0893b323725d6248749e2012))
* Professional, high-resolution Agents, Managers and Actors, and ten new outfits ([0ffa136](https://github.com/adrianeyre/ai-office/commit/0ffa13623024bd575b6cc0861d5a5f4d66949708))
* The list item under the pointer lights up as a whole ([76f2c60](https://github.com/adrianeyre/ai-office/commit/76f2c60046415a4e130bb34dd4f31ea9825a5d94))

## [2.22.0](https://github.com/adrianeyre/ai-office/compare/v2.21.1...v2.22.0) (2026-12-28)

### Features

* a signed webhook can start a Hook ([#274](https://github.com/adrianeyre/ai-office/issues/274), [#275](https://github.com/adrianeyre/ai-office/issues/275)) ([1737542](https://github.com/adrianeyre/ai-office/commit/1737542206ba9a28d775f8f3d3a5120ab3d81bb0))
* Dictation, for speaking to the Manager, and transcription in the Gateway ([#272](https://github.com/adrianeyre/ai-office/issues/272), [#273](https://github.com/adrianeyre/ai-office/issues/273)) ([46d1b3f](https://github.com/adrianeyre/ai-office/commit/46d1b3f99adbd6bc4fba664d1bec45c9aa7186b7))
* Paid Features, each with a switch and a monthly limit ([1f5f53d](https://github.com/adrianeyre/ai-office/commit/1f5f53df6c6f4851de8d23c27ffd4320f94bd796)), closes [#260](https://github.com/adrianeyre/ai-office/issues/260), references [#260](https://github.com/adrianeyre/ai-office/issues/260)
* Skill Proposals, from the steps Agents repeat ([2c736b7](https://github.com/adrianeyre/ai-office/commit/2c736b789b9c8a5a796d2d7403ad7063b6721ff6)), references [#276](https://github.com/adrianeyre/ai-office/issues/276) [#277](https://github.com/adrianeyre/ai-office/issues/277)
* Telegram, for asking, answering and hearing back from your phone ([8b70555](https://github.com/adrianeyre/ai-office/commit/8b70555d41288d0bfa99f51be73a8614c99a4738)), closes [#262](https://github.com/adrianeyre/ai-office/issues/262) [#263](https://github.com/adrianeyre/ai-office/issues/263) [#264](https://github.com/adrianeyre/ai-office/issues/264), references [#265](https://github.com/adrianeyre/ai-office/issues/265) [#266](https://github.com/adrianeyre/ai-office/issues/266)
* texts and calls, to the Owner's own number through their Twilio ([62f9425](https://github.com/adrianeyre/ai-office/commit/62f94251f2971c406c96f05e7ce8213561fa33e1)), references [#267](https://github.com/adrianeyre/ai-office/issues/267) [#268](https://github.com/adrianeyre/ai-office/issues/268) [#269](https://github.com/adrianeyre/ai-office/issues/269) [#270](https://github.com/adrianeyre/ai-office/issues/270) [#271](https://github.com/adrianeyre/ai-office/issues/271)

### Bug Fixes

* Say why a PIN or number was refused; let a new colour scheme be drawn before axe looks ([381e6a0](https://github.com/adrianeyre/ai-office/commit/381e6a014640c190150fcb1e482d65f179f6d64c))
* The orchestrator uses Communications only for types and tests ([c493a29](https://github.com/adrianeyre/ai-office/commit/c493a294529766f01067efc6b62eaf53cce21deb))

## [2.21.1](https://github.com/adrianeyre/ai-office/compare/v2.21.0...v2.21.1) (2026-12-28)

### Performance Improvements

* **issues:** sort 10,000 titles with one collator ([7dbb837](https://github.com/adrianeyre/ai-office/commit/7dbb83753d023bc551b341e4c3fc407ac9f36b75))

## [2.21.0](https://github.com/adrianeyre/ai-office/compare/v2.20.0...v2.21.0) (2026-12-28)

### Features

* every issue behind one list, and an Assigned Agent for each ([546afb5](https://github.com/adrianeyre/ai-office/commit/546afb55abd544375ecc960717e29c70988935e0)), references [#287](https://github.com/adrianeyre/ai-office/issues/287) [#289](https://github.com/adrianeyre/ai-office/issues/289) [#290](https://github.com/adrianeyre/ai-office/issues/290) [#291](https://github.com/adrianeyre/ai-office/issues/291)
* the Issues page, its panel and its Agent picker ([25a850a](https://github.com/adrianeyre/ai-office/commit/25a850a9daf95fad8d634d739915eacf6b0bdf04)), references [#288](https://github.com/adrianeyre/ai-office/issues/288) [#289](https://github.com/adrianeyre/ai-office/issues/289) [#290](https://github.com/adrianeyre/ai-office/issues/290) [#292](https://github.com/adrianeyre/ai-office/issues/292) [#293](https://github.com/adrianeyre/ai-office/issues/293)

## [2.20.0](https://github.com/adrianeyre/ai-office/compare/v2.19.0...v2.20.0) (2026-12-28)

### Features

* **brief-output:** give brief to Agents, with a switch, and compare it in a Coder Trial ([ae9cc9d](https://github.com/adrianeyre/ai-office/commit/ae9cc9dbabc0e99dbbd554235ff0c7f7c8420074)), references [#284](https://github.com/adrianeyre/ai-office/issues/284) [#285](https://github.com/adrianeyre/ai-office/issues/285)
* **brief-output:** measure how much of coders' input is commands' output ([8e5a432](https://github.com/adrianeyre/ai-office/commit/8e5a432445accff7db04bbd3cdf0e5d703051443)), references [#282](https://github.com/adrianeyre/ai-office/issues/282)
* **doctor:** check the machine, .env, the database and what AI Office uses ([2966f7d](https://github.com/adrianeyre/ai-office/commit/2966f7d80ad96c45df9e1680a31283a3163f5887)), references [#258](https://github.com/adrianeyre/ai-office/issues/258) [#259](https://github.com/adrianeyre/ai-office/issues/259)
* **sandbox:** the brief command, which shows what matters of a long output ([a0074ce](https://github.com/adrianeyre/ai-office/commit/a0074cea76c621264ccd5a1013be2043a51a2f72)), references [#283](https://github.com/adrianeyre/ai-office/issues/283)

## [2.19.0](https://github.com/adrianeyre/ai-office/compare/v2.18.1...v2.19.0) (2026-12-28)

### Features

* look MCP tools up when there are many ([cfbbb4c](https://github.com/adrianeyre/ai-office/commit/cfbbb4c33251076dd1c650c87fe04eac07fb4427)), closes [#279](https://github.com/adrianeyre/ai-office/issues/279) [#280](https://github.com/adrianeyre/ai-office/issues/280) [#281](https://github.com/adrianeyre/ai-office/issues/281)

## [2.18.1](https://github.com/adrianeyre/ai-office/compare/v2.18.0...v2.18.1) (2026-12-28)

### Bug Fixes

* **deployments:** do not read a Deployment's own run as a check ([#226](https://github.com/adrianeyre/ai-office/issues/226)) ([7d94b75](https://github.com/adrianeyre/ai-office/commit/7d94b75b561158c7e0b58010e330f377d3ac958a))

## [2.18.0](https://github.com/adrianeyre/ai-office/compare/v2.17.0...v2.18.0) (2026-12-28)

### Features

* Exploratory QA ([#244](https://github.com/adrianeyre/ai-office/issues/244)) ([7261717](https://github.com/adrianeyre/ai-office/commit/72617176c6f59d6203ec842639ce8ff38ab0b9eb))
* Flaky Test Quarantine ([#238](https://github.com/adrianeyre/ai-office/issues/238)) ([703524d](https://github.com/adrianeyre/ai-office/commit/703524d14e5c0837295649700e3d98d83f0e097b))
* Regression Budgets for bundle size, accessibility and page speed ([#237](https://github.com/adrianeyre/ai-office/issues/237)) ([a386195](https://github.com/adrianeyre/ai-office/commit/a386195f757e5c6df6c514e444f97f0d3c947cf3))
* Risk Score, and merging automatically up to it ([#218](https://github.com/adrianeyre/ai-office/issues/218) to [#220](https://github.com/adrianeyre/ai-office/issues/220)) ([eaa5e49](https://github.com/adrianeyre/ai-office/commit/eaa5e4932da116544a4e741280b92092a5b8868a))
* settings and tables for Test Strength, Risk Score and the quality gates ([6295b34](https://github.com/adrianeyre/ai-office/commit/6295b346ee233a34a91b92aa93ba1439b06759be))
* Test Strength, measured with Planted Breaks ([#213](https://github.com/adrianeyre/ai-office/issues/213) to [#217](https://github.com/adrianeyre/ai-office/issues/217)) ([960a500](https://github.com/adrianeyre/ai-office/commit/960a500019d9d07fe5fc6f7bdfb8243ac48f553c))

### Bug Fixes

* let the look back's button wrap on a phone, and record what holds each criterion ([2fcb88e](https://github.com/adrianeyre/ai-office/commit/2fcb88e99d4370da433efc1c6de3685c5e601e34))
* the pen-test seed's Floors may have any Merge Policy ([cc9177e](https://github.com/adrianeyre/ai-office/commit/cc9177ef75cd6ba3df00b1eb4162166238619990))

## [2.17.0](https://github.com/adrianeyre/ai-office/compare/v2.16.0...v2.17.0) (2026-12-27)

### Features

* **code-map:** parse a repository's TypeScript and JavaScript and keep what uses what ([#242](https://github.com/adrianeyre/ai-office/issues/242)) ([3424479](https://github.com/adrianeyre/ai-office/commit/34244798876efe37954be70e6d97761d56239d3e))
* Coder Trials, scored by the tests that were merged ([#232](https://github.com/adrianeyre/ai-office/issues/232), [#233](https://github.com/adrianeyre/ai-office/issues/233), [#234](https://github.com/adrianeyre/ai-office/issues/234), [#235](https://github.com/adrianeyre/ai-office/issues/235), [#236](https://github.com/adrianeyre/ai-office/issues/236)) ([803ee34](https://github.com/adrianeyre/ai-office/commit/803ee3427ba7752fd2b4f7bf1c084e2541ee1160))
* Dependency Upkeep and Migration Campaigns ([#245](https://github.com/adrianeyre/ai-office/issues/245), [#246](https://github.com/adrianeyre/ai-office/issues/246)) ([6b751f2](https://github.com/adrianeyre/ai-office/commit/6b751f2381297aaa574b793f74916ddf09c7a5e2))
* let several Models compete for a hard issue's first attempt ([#243](https://github.com/adrianeyre/ai-office/issues/243)) ([dfb8c83](https://github.com/adrianeyre/ai-office/commit/dfb8c83e15a4477f49242be8bdaed8132f157df6))
* Model Recommendations from the Scorecard, which the Owner approves ([#239](https://github.com/adrianeyre/ai-office/issues/239)) ([78942bf](https://github.com/adrianeyre/ai-office/commit/78942bf576ae25ce2a463e04aa1632128b6326c8))
* **orchestrator:** write a weekly Bottleneck Report, and suggest, apply and judge one change ([#240](https://github.com/adrianeyre/ai-office/issues/240)) ([8c5facc](https://github.com/adrianeyre/ai-office/commit/8c5faccfa1fda2984f8b6dfe4dfb046b09f088ca))
* **review:** find Dependent Code with the Code Map, falling back to text ([#242](https://github.com/adrianeyre/ai-office/issues/242)) ([768bbd4](https://github.com/adrianeyre/ai-office/commit/768bbd48dca28d15b4741ac8c9c009b57101482b))
* **runners:** run sandboxes on other machines, over a connection they open, on numbered leases ([212067c](https://github.com/adrianeyre/ai-office/commit/212067cf7b46aa06dd8eb15ea54791467e197543))
* **server:** enrol Runners, take their connections and place sandboxes on them ([9de8913](https://github.com/adrianeyre/ai-office/commit/9de891340d8b51b04bb69313eec8c8bb6e8c1b06))
* **web:** a Runners page to add, watch and remove machines ([cf9924b](https://github.com/adrianeyre/ai-office/commit/cf9924b87bcfe53969787c5c8322f42fb4be5caa))
* **web:** set up Competing Attempts and see how each went ([#243](https://github.com/adrianeyre/ai-office/issues/243)) ([4d938b7](https://github.com/adrianeyre/ai-office/commit/4d938b70ca9dbb29a059c51a8218c3381851c242))
* **web:** show a Floor's Bottleneck Reports, with Apply and Put back ([#240](https://github.com/adrianeyre/ai-office/issues/240)) ([d74501c](https://github.com/adrianeyre/ai-office/commit/d74501c59f3af03a79b5b093615ac03f3773f9b2))

### Bug Fixes

* **web:** say plainly when a card has nothing yet; follow the new sign-in address in a test ([722c033](https://github.com/adrianeyre/ai-office/commit/722c033635eed2dd4eba490e6a3e4fcd5c9d8376))

## [2.16.0](https://github.com/adrianeyre/ai-office/compare/v2.15.0...v2.16.0) (2026-12-27)

### Features

* **manager-screen:** the Manager Screen in three layouts, decisions on the phone and new products ([e2be217](https://github.com/adrianeyre/ai-office/commit/e2be217b5c0de9115f9b726716045362c491bb8d))
* **manager-screen:** the server side of the Manager Screen, phone decisions and new products ([8fe7c15](https://github.com/adrianeyre/ai-office/commit/8fe7c156db2894d7740838fba534c9b817ee2b6f))

### Bug Fixes

* **notice-board:** a phone merges on the decision's own page ([94353c8](https://github.com/adrianeyre/ai-office/commit/94353c8993a9ef0c66882f6c0449711ee95876e5))

## [2.15.0](https://github.com/adrianeyre/ai-office/compare/v2.14.1...v2.15.0) (2026-12-27)

### Features

* deploy after merge, approve production and roll back ([#221](https://github.com/adrianeyre/ai-office/issues/221) to [#225](https://github.com/adrianeyre/ai-office/issues/225)) ([63f8b43](https://github.com/adrianeyre/ai-office/commit/63f8b435da785ddf552c1f36a24d86ec415be184))
* **github:** start and follow a workflow, and list what merged lately ([#221](https://github.com/adrianeyre/ai-office/issues/221)) ([94dd251](https://github.com/adrianeyre/ai-office/commit/94dd25166b586658507b995345b3d494f5ac0f20))
* Production Watch files Sentry errors as issues that wait ([#227](https://github.com/adrianeyre/ai-office/issues/227) to [#231](https://github.com/adrianeyre/ai-office/issues/231)) ([df9b311](https://github.com/adrianeyre/ai-office/commit/df9b31158fc0f0bfb7552d03314e2a21ef5d78aa))
* Staged Rollouts with Unleash, Outcome Checks, and the deployment guide ([#226](https://github.com/adrianeyre/ai-office/issues/226), [#247](https://github.com/adrianeyre/ai-office/issues/247), [#248](https://github.com/adrianeyre/ai-office/issues/248)) ([af3719e](https://github.com/adrianeyre/ai-office/commit/af3719e52e9d2995388f209656542c7affb552ba))

### Bug Fixes

* keep the server up when the database is down as Deployments start ([b797b18](https://github.com/adrianeyre/ai-office/commit/b797b18bfcbc52faf20db47f29c39cac313f100d)), references [#221](https://github.com/adrianeyre/ai-office/issues/221) [#231](https://github.com/adrianeyre/ai-office/issues/231) [#247](https://github.com/adrianeyre/ai-office/issues/247)

## [2.14.1](https://github.com/adrianeyre/ai-office/compare/v2.14.0...v2.14.1) (2026-12-27)

### Bug Fixes

* **glossary:** allow everyday words the Floor Templates use ([0f7b661](https://github.com/adrianeyre/ai-office/commit/0f7b66167fa5622c1135c4fa322ea6324285cac7)), references [#201](https://github.com/adrianeyre/ai-office/issues/201)

## [2.14.0](https://github.com/adrianeyre/ai-office/compare/v2.13.0...v2.14.0) (2026-12-27)

### Features

* **agents:** delete a removed Floor's Agents, and unused ones from Agent Settings ([3754684](https://github.com/adrianeyre/ai-office/commit/37546845e0ffbee895f8903ffca81ff4d3fc3af4))

## [2.13.0](https://github.com/adrianeyre/ai-office/compare/v2.12.0...v2.13.0) (2026-12-27)

### Features

* let Agents ask for MCP Servers, and add Advanced Configuration ([8332ed8](https://github.com/adrianeyre/ai-office/commit/8332ed8e4937f6d4d2e490786298b290b4314e90))

## [2.12.0](https://github.com/adrianeyre/ai-office/compare/v2.11.1...v2.12.0) (2026-12-27)

### Features

* **auth:** sign in with a passkey ([8785a9c](https://github.com/adrianeyre/ai-office/commit/8785a9c722e3fec725842124c768d4ae8732bf64)), references [#150](https://github.com/adrianeyre/ai-office/issues/150)
* **db:** keep Work Hours, Headroom Check waits, Spend Caps and first Forecasts ([7750e2c](https://github.com/adrianeyre/ai-office/commit/7750e2c4cb92e90c7c01bf7b7550bf2823d2efa7))
* forecast how long a Batch takes, and compare it at the Wrap-up ([#124](https://github.com/adrianeyre/ai-office/issues/124), [#125](https://github.com/adrianeyre/ai-office/issues/125)) ([eaed3ce](https://github.com/adrianeyre/ai-office/commit/eaed3ce981852b0cd713581edfd667191d280879))
* **github:** tags, releases and the pull requests landed since a commit ([2843cb5](https://github.com/adrianeyre/ai-office/commit/2843cb518a28b57baa66d61e13846f70909b506e))
* Headroom Check, Work Hours and estimates from finished issues ([fdba419](https://github.com/adrianeyre/ai-office/commit/fdba41967e9832f807732948ac7604b01e997026))
* releases, proposed in the Manager chat and approved by the Owner ([#149](https://github.com/adrianeyre/ai-office/issues/149)) ([f8a2c16](https://github.com/adrianeyre/ai-office/commit/f8a2c16f16b549fd7199effaa38205c161428f94))
* show Forecasts, Work Hours and headroom in the web app, with the guides ([#120](https://github.com/adrianeyre/ai-office/issues/120)–[#125](https://github.com/adrianeyre/ai-office/issues/125)) ([aa31957](https://github.com/adrianeyre/ai-office/commit/aa31957ceedcfd41f068a23e21c45b43d4a8a510))
* Spend Caps on requests to AI Accounts billed by use ([5c402af](https://github.com/adrianeyre/ai-office/commit/5c402afa408b6ca608ba00240537d5b08319767c)), closes [#126](https://github.com/adrianeyre/ai-office/issues/126) [#127](https://github.com/adrianeyre/ai-office/issues/127)

## [2.11.1](https://github.com/adrianeyre/ai-office/compare/v2.11.0...v2.11.1) (2026-12-27)

### Bug Fixes

* **mcp:** what the retest of M1-1 to M1-14 found short ([a765fb7](https://github.com/adrianeyre/ai-office/commit/a765fb76cae854707efb3f7da4affa959a060a8e))

## [2.11.0](https://github.com/adrianeyre/ai-office/compare/v2.10.0...v2.11.0) (2026-12-27)

### Features

* **corrections:** propose Guidelines each week from Corrections that repeat, with their evidence ([#118](https://github.com/adrianeyre/ai-office/issues/118), [#119](https://github.com/adrianeyre/ai-office/issues/119)) ([f181097](https://github.com/adrianeyre/ai-office/commit/f181097005c6a5003de864ee9b72561590afb686))
* **corrections:** record what the Owner and reviewers put right, for 90 days ([#117](https://github.com/adrianeyre/ai-office/issues/117)) ([75ab7dc](https://github.com/adrianeyre/ai-office/commit/75ab7dc2896cdb05a81ca73fb16b14ac95f6925e))
* **mcp:** add 100 more services to the MCP Catalogue ([09ecbe7](https://github.com/adrianeyre/ai-office/commit/09ecbe724fe52d89bd0b724dc1c538cf9a54ddcd)), references [#193](https://github.com/adrianeyre/ai-office/issues/193)
* **mcp:** add 73 more services to the MCP Catalogue, most for video and audio ([7346345](https://github.com/adrianeyre/ai-office/commit/7346345fa4f9f009f6a8987a365fdee6e6c1e6d9)), references [#193](https://github.com/adrianeyre/ai-office/issues/193)
* **office-search:** find anything on any Floor with Ctrl+K ([#146](https://github.com/adrianeyre/ai-office/issues/146)) ([ed1fb98](https://github.com/adrianeyre/ai-office/commit/ed1fb9877129f402c9263585e37821adbbcadebf))
* **request-inbox:** adopt other people's issues in the Owner's own words, or dismiss them ([#145](https://github.com/adrianeyre/ai-office/issues/145)) ([b323628](https://github.com/adrianeyre/ai-office/commit/b3236282f1f13c46442667a532c553594c56763b))
* **reviewer-trials:** compare reviewer Models over past pull requests with Known Bugs ([#147](https://github.com/adrianeyre/ai-office/issues/147)) ([e88b77c](https://github.com/adrianeyre/ai-office/commit/e88b77ce5305b4b0803f99e7ff708334203cd742))
* **reviewer-trials:** use Merge Watch's confirmed breaks as Known Bugs ([#147](https://github.com/adrianeyre/ai-office/issues/147)) ([33fba56](https://github.com/adrianeyre/ai-office/commit/33fba564927cc4de587722bd55d72b461d2d60d7))
* **security-alerts:** file GitHub's alerts as issues that wait for the Owner, most severe first ([#144](https://github.com/adrianeyre/ai-office/issues/144)) ([8824851](https://github.com/adrianeyre/ai-office/commit/8824851601820adec6f1207be4942dbead7ec55f))
* **security-alerts:** read GitHub's alerts, with each Floor's severities and the tables they need ([#144](https://github.com/adrianeyre/ai-office/issues/144)) ([b0d1afb](https://github.com/adrianeyre/ai-office/commit/b0d1afb39a1e129f5cc77da0fe4456746a394926))
* **settings:** put back a settings change from the Activity Feed ([#115](https://github.com/adrianeyre/ai-office/issues/115), [#116](https://github.com/adrianeyre/ai-office/issues/116)) ([7ddc5ee](https://github.com/adrianeyre/ai-office/commit/7ddc5eed14f0016abcea2a12d8d2b4875acff329))

### Bug Fixes

* **glossary:** allow "registry", which the Floor Templates use ([76de62c](https://github.com/adrianeyre/ai-office/commit/76de62c6e6696537a6e4bc68e2362af39aad0f3d))
* **office-search:** keep the keyboard on a setting opened with Enter ([f798137](https://github.com/adrianeyre/ai-office/commit/f798137aa90cb8df63efab6ac276f314f87100d7))
* **office-search:** name the menu's Search button by its visible words ([a62def7](https://github.com/adrianeyre/ai-office/commit/a62def779819ad364849e1bd945667cdbec22557))
* **undo:** send the Owner to an MCP Server's own page to change it back ([#115](https://github.com/adrianeyre/ai-office/issues/115)) ([6aec672](https://github.com/adrianeyre/ai-office/commit/6aec672a14192e451346d1518579eb6429686b93))

### Performance Improvements

* **office-search:** keep searches for common words within half a second ([0fd3359](https://github.com/adrianeyre/ai-office/commit/0fd33595cfed154ebf75ab8989d6921f23cbff4e))

## [2.10.0](https://github.com/adrianeyre/ai-office/compare/v2.9.0...v2.10.0) (2026-12-26)

### Features

* **mcp:** the MCP Catalogue, 155 services by name, category and type ([bd770c5](https://github.com/adrianeyre/ai-office/commit/bd770c50252873f8a2a62d68e2f7ff63c6824fe5))

## [2.9.0](https://github.com/adrianeyre/ai-office/compare/v2.8.1...v2.9.0) (2026-12-26)

### Features

* **joint-batches:** plan, check, file and work one Goal across Floors ([0f1dc5a](https://github.com/adrianeyre/ai-office/commit/0f1dc5a54e45f37ab4e1b9b3ca69ad4b85695c11))
* **joint-batches:** the whiteboard, API tests, guide and the migration ([29e4398](https://github.com/adrianeyre/ai-office/commit/29e43984cfea16dce9fcd20f769e71dc229e5e74))
* **merge-watch:** watch each Floor's default branch: GitHub calls, store, judging, reverts and the merge gate ([fdd15be](https://github.com/adrianeyre/ai-office/commit/fdd15be9f0be9d45bcaa405f75f77147ae5fec82))
* **merge-watch:** wire Merge Watch into the server, the gate, webhooks and the web app ([1114301](https://github.com/adrianeyre/ai-office/commit/11143017945f1b73c7d72b97563af5bbf89b3ec5))
* **skills:** keep each Skill's past versions, and offer its Git source's updates ([fba0c1e](https://github.com/adrianeyre/ai-office/commit/fba0c1e27903205efdc27dc2eb28e01cbe935096)), references [#152](https://github.com/adrianeyre/ai-office/issues/152)
* **triage:** hold issues that look like duplicates, or already fixed ([#151](https://github.com/adrianeyre/ai-office/issues/151)) ([c455af9](https://github.com/adrianeyre/ai-office/commit/c455af9502e415c1df1048e6862e73e035dee8ee))

## [2.8.1](https://github.com/adrianeyre/ai-office/compare/v2.8.0...v2.8.1) (2026-12-26)

### Bug Fixes

* **web:** line up the services in Add an MCP Server ([3de1a6f](https://github.com/adrianeyre/ai-office/commit/3de1a6ff5a642d695cb3a7319a77bb001cdb2a85))

## [2.8.0](https://github.com/adrianeyre/ai-office/compare/v2.7.0...v2.8.0) (2026-12-26)

### Features

* **backups:** make, test, keep and tell of daily Backups ([bd86584](https://github.com/adrianeyre/ai-office/commit/bd86584c06206a68d55b73d7a1e6624f0f37adab)), references [#134](https://github.com/adrianeyre/ai-office/issues/134) [#135](https://github.com/adrianeyre/ai-office/issues/135) [#136](https://github.com/adrianeyre/ai-office/issues/136)
* **backups:** restore one with pnpm restore, under docker compose too ([322e0e2](https://github.com/adrianeyre/ai-office/commit/322e0e25087345f4b7144b797b37c787fa539f57)), references [#137](https://github.com/adrianeyre/ai-office/issues/137)
* **backups:** schema, database dump, encrypted file and storage ([ab3a3d0](https://github.com/adrianeyre/ai-office/commit/ab3a3d093e88f92a689738088bc3c27beaa290e1)), references [#134](https://github.com/adrianeyre/ai-office/issues/134) [#135](https://github.com/adrianeyre/ai-office/issues/135)
* **backups:** serve Backups' settings, test, Back up now and reminder ([f1f8e52](https://github.com/adrianeyre/ai-office/commit/f1f8e52e61638283851873bac51a671d41f0f297))
* **backups:** the Backups card, and Overview's reminder ([6723a9c](https://github.com/adrianeyre/ai-office/commit/6723a9c2a5278bdcaddcd91df72e0890e8c9e962))
* **previews:** open a pull request's Preview, with its state and commit ([4d83ffb](https://github.com/adrianeyre/ai-office/commit/4d83ffb0ef15d1b8d0bfee0350ff0273010076e0)), closes [#131](https://github.com/adrianeyre/ai-office/issues/131) [#132](https://github.com/adrianeyre/ai-office/issues/132) [#133](https://github.com/adrianeyre/ai-office/issues/133)
* **previews:** run a pull request's branch behind a relay and a domain of its own ([5d31556](https://github.com/adrianeyre/ai-office/commit/5d31556276783bd41848c3ad217444f134f5d8d0))
* **review:** keep before and after screenshots of the screens a pull request changes ([b39cf8d](https://github.com/adrianeyre/ai-office/commit/b39cf8d20bec2dbbb7c84527e7844b2a0a9fc74b)), closes [#128](https://github.com/adrianeyre/ai-office/issues/128) [#129](https://github.com/adrianeyre/ai-office/issues/129) [#130](https://github.com/adrianeyre/ai-office/issues/130)

## [2.7.0](https://github.com/adrianeyre/ai-office/compare/v2.6.1...v2.7.0) (2026-12-26)

### Features

* **mcp:** MCP Servers behind the AI Gateway, for Agents and API keys ([a45b439](https://github.com/adrianeyre/ai-office/commit/a45b43962cdef26c3024044998cdfd10c6fa2073))
* **web:** the MCP Servers page, its live map, and switches on each caller ([6a60fec](https://github.com/adrianeyre/ai-office/commit/6a60fec1dd01054efc71f1c50e9acd846002400a))

### Bug Fixes

* **mcp:** what the pen-test of MCP Servers found, M1-1 to M1-14 ([8eacb20](https://github.com/adrianeyre/ai-office/commit/8eacb205da15d8aa0e25bb1f28809ca1eee1bc1e))

## [2.6.1](https://github.com/adrianeyre/ai-office/compare/v2.6.0...v2.6.1) (2026-12-26)

### Bug Fixes

* **templates:** let Floor Templates use preview, backup, snapshot and staging in their everyday senses ([33b5f0a](https://github.com/adrianeyre/ai-office/commit/33b5f0a2f9dc655fd6c0595692fa3c62b634349f))

## [2.6.0](https://github.com/adrianeyre/ai-office/compare/v2.5.1...v2.6.0) (2026-12-26)

### Features

* **review:** show reviewers the Dependent Code of a pull request ([d35aa78](https://github.com/adrianeyre/ai-office/commit/d35aa786295c489602177c313c772c376ad86ff3)), closes [#103](https://github.com/adrianeyre/ai-office/issues/103) [#104](https://github.com/adrianeyre/ai-office/issues/104) [#105](https://github.com/adrianeyre/ai-office/issues/105)

### Bug Fixes

* **review:** always wait for a Dependent Code clone to be deleted ([b0dcfb0](https://github.com/adrianeyre/ai-office/commit/b0dcfb00811f1987db4b275108f6ef6dfe426958))

## [2.5.1](https://github.com/adrianeyre/ai-office/compare/v2.5.0...v2.5.1) (2026-12-24)

### Bug Fixes

* **ai-accounts:** mark an account's maximum usage on its usage bar ([1649399](https://github.com/adrianeyre/ai-office/commit/1649399cb5ee430a6789a93b355344f149ed7a2c))

## [2.5.0](https://github.com/adrianeyre/ai-office/compare/v2.4.0...v2.5.0) (2026-12-23)

### Features

* **ai-accounts:** sliders for the most of each usage window an account may use ([abeefb6](https://github.com/adrianeyre/ai-office/commit/abeefb6de93d05e329503e4b090da25fdfc8d61d))

## [2.4.0](https://github.com/adrianeyre/ai-office/compare/v2.3.1...v2.4.0) (2026-12-23)

### Features

* **floors:** show GitHub repositories saved in the database at once ([e69a051](https://github.com/adrianeyre/ai-office/commit/e69a051aa95b87eae42e4532565b42b16d7ad412))

## [2.3.1](https://github.com/adrianeyre/ai-office/compare/v2.3.0...v2.3.1) (2026-12-15)

### Bug Fixes

* **ci:** turn off packages.microsoft.com when the Chromium install fails ([0ff50a5](https://github.com/adrianeyre/ai-office/commit/0ff50a571531e816753a28e47ec2a56c7d18ea3e))

## [2.3.0](https://github.com/adrianeyre/ai-office/compare/v2.2.0...v2.3.0) (2026-12-15)

### Features

* a Batch keeps the Goal it was made for ([6729d78](https://github.com/adrianeyre/ai-office/commit/6729d782488cb8fcec70788e607935c51b70cf01))
* a replan against the Owner's note may split, drop or add issues, held until approval ([0e8e282](https://github.com/adrianeyre/ai-office/commit/0e8e282644ff5c5e8c8c1b67c74c7bf7531a0e77)), references [#4](https://github.com/adrianeyre/ai-office/issues/4)
* **db:** keep the Owner's answers to triage's questions with each issue's triage ([2b2fff2](https://github.com/adrianeyre/ai-office/commit/2b2fff24ae376b3fe64dc74e17dc082126ec0860))
* **db:** migration 0003 for the Steering work in flight PRD ([e188c1c](https://github.com/adrianeyre/ai-office/commit/e188c1c223e02141bad4417531794de34241760c))
* **db:** owner_comments and owner_comment_polls ([d1c729b](https://github.com/adrianeyre/ai-office/commit/d1c729b6360ca3334de68739519e7c3247d34aef))
* **db:** owner_send_backs, and the Scorecard's owner_rounds ([8b50345](https://github.com/adrianeyre/ai-office/commit/8b5034558f9a6f32c3344d71202125e6cc524b05))
* **events:** record before and after values, and who changed them, in config.changed ([74a0879](https://github.com/adrianeyre/ai-office/commit/74a08797323da40f48921b2b12c55f49e889adf4))
* **events:** record Role and Skill edits before and after, and by whom ([c6b2628](https://github.com/adrianeyre/ai-office/commit/c6b26285b172df753995d4ae1fa3b88682916adf))
* Floor Secret schemas, and config.changed naming a secret and its Stages ([911e9de](https://github.com/adrianeyre/ai-office/commit/911e9de13508901cff0176081c81374bcda0b53c))
* Floor Secrets kept sealed, set only by the Owner through their API ([eed006f](https://github.com/adrianeyre/ai-office/commit/eed006fca6fdb82e93329ecde2510dfe0c875a90))
* **gateway, communications:** record each setting's change in config.changed ([234cc71](https://github.com/adrianeyre/ai-office/commit/234cc714b806f2474a5aecde1d150cf3dd56a089))
* **github:** comments since a time, inline review comments, text as created and reactions ([fec0b7a](https://github.com/adrianeyre/ai-office/commit/fec0b7a0c597662f0409793dd67c81fd802f1cfd))
* mark scheduled work on the wall board and the Overview page ([f631825](https://github.com/adrianeyre/ai-office/commit/f631825f2b64a97fc96a58193cef7305391452a3))
* **orchestrator, server:** an Owner Comment on an issue waiting on triage answers its questions ([69894da](https://github.com/adrianeyre/ai-office/commit/69894daa26b05d9d78ef50ce502645782f3f876b))
* **orchestrator:** Owner Comments send in-flight work back to the coder, outside the caps ([94218d0](https://github.com/adrianeyre/ai-office/commit/94218d04e68aab3046a2594f03e4304539bb8ffd))
* **orchestrator:** read Owner Comments from GitHub, by webhook and by polling ([f545f6f](https://github.com/adrianeyre/ai-office/commit/f545f6fa8af17ad09ae551ab89df1bd9ea64d668))
* **orchestrator:** record each setting's change in config.changed ([99252b3](https://github.com/adrianeyre/ai-office/commit/99252b3920f07b1994168e17ffefdd1d32b1604d))
* **orchestrator:** refuse pushes that hold a Floor Secret's value ([dea8eae](https://github.com/adrianeyre/ai-office/commit/dea8eaea6db3e31a92cee17337d5837c327fb76e))
* **orchestrator:** send a needs-human issue back to the coder from AI Office ([1b8ea5e](https://github.com/adrianeyre/ai-office/commit/1b8ea5ec35d796f6a25cfb479b8f3a3631339f4a))
* **orchestrator:** triage again with the Owner's answers after the issue's text ([bdb8019](https://github.com/adrianeyre/ai-office/commit/bdb8019eb978da19230568468540f027cbc35d42))
* Plan change requests in the shared schema, plan.changes_requested and plans.changes_requested ([9621b37](https://github.com/adrianeyre/ai-office/commit/9621b37a41650087da7417249a27394903f7c5fa))
* plans keep the issues filed for a request for changes, with the issue each was split from ([6452afa](https://github.com/adrianeyre/ai-office/commit/6452afa1816284bd7b608613037b0f740d90a304))
* POST request-changes on a Batch, Owner-only, with the note's length checked ([19c97ee](https://github.com/adrianeyre/ai-office/commit/19c97ee693d2e23b899ecf1afa4c90ef3fb7469d))
* queue scheduled work behind the Owner's ([b59a6e7](https://github.com/adrianeyre/ai-office/commit/b59a6e77211ab8bda7f84b932e71b026e06ea39e))
* redact Floor Secrets everywhere AI Office writes ([2911cca](https://github.com/adrianeyre/ai-office/commit/2911cca1b4693434cebcc12adab791afa8084b5a))
* Request changes on the whiteboard, with the note shown on the next version ([e78b7ea](https://github.com/adrianeyre/ai-office/commit/e78b7ea6209db901a79a04dca7d142e56e3866aa))
* Secrets card in Floor settings, with its warning ([2ab80d0](https://github.com/adrianeyre/ai-office/commit/2ab80d038243456ccc19bd39424db945e2d8df50))
* **server:** POST /api/floors/:floorId/issues/:issue/send-back ([738a86f](https://github.com/adrianeyre/ai-office/commit/738a86f7f28d854f7f8c6859a3ab9c13a6eeefbe))
* **server:** record which Owner password or API key changed a setting ([52cde2a](https://github.com/adrianeyre/ai-office/commit/52cde2a3575593007629978173c3f36d2e06efd2))
* **server:** send in-flight work back from Owner Comments; name the Owner's Handoff in the Activity Feed ([14f9a95](https://github.com/adrianeyre/ai-office/commit/14f9a951a43439fc0a643a8a676157dbea2f1366))
* tell every Stage's Agent why a Batch's issue exists ([347061f](https://github.com/adrianeyre/ai-office/commit/347061fb0b7497fb819f583dcfa3c6baec2695cc))
* the Manager replans a Plan against the Owner's request for changes ([c120772](https://github.com/adrianeyre/ai-office/commit/c120772246132c097c10c7d1e30020462c8b68fc))
* the owner.comment event and what an Owner Comment starts with ([6a3c7f7](https://github.com/adrianeyre/ai-office/commit/6a3c7f7f4f46f913790501f9c1abcfe3ddb60e0c))
* the push.refused_secret event ([7b98c9b](https://github.com/adrianeyre/ai-office/commit/7b98c9b93af9e05d990b1c9df12efb0993aff4df))
* **web:** mark issues filed for the changes asked for on the whiteboard ([9b3dfa3](https://github.com/adrianeyre/ai-office/commit/9b3dfa3bdaaa33ced61b106f4a43559b2fc2d6a9))
* **web:** Send back to the coder on the needs-human Notice and wall board card ([3034129](https://github.com/adrianeyre/ai-office/commit/30341295ad032b86c1e62ca0985b2a0b1ca33dd1))
* **web:** show settings changes before and after, by whom, and filter by it ([b165422](https://github.com/adrianeyre/ai-office/commit/b1654223bf70294bd534df848fa9716d2ce0d9d3))
* **web:** show the Owner's hand-backs on the Scorecard ([48b6055](https://github.com/adrianeyre/ai-office/commit/48b6055948f4cf1a4f74585c9957141d345308da))
* work and QA sandboxes get the Floor Secrets ticked for their Stage ([9481a31](https://github.com/adrianeyre/ai-office/commit/9481a310e6ba8502c676e9647bb6537ec7eec4b3))

### Bug Fixes

* **orchestrator:** an issue sent back after its Batch finished keeps why its work exists ([ad34202](https://github.com/adrianeyre/ai-office/commit/ad3420291139ec7ce0dacfbf986347327941c2bc))
* **orchestrator:** an issue with two stage labels does not stop a Floor's Owner Comments poll ([b896971](https://github.com/adrianeyre/ai-office/commit/b896971c4bf38cfcab3bfb5651613efd4523aef6))
* **orchestrator:** tell reviewers the round as it counts, the Owner's rounds left out ([a8bfa28](https://github.com/adrianeyre/ai-office/commit/a8bfa28ff25ec3cbee2422555b5a6187d8260567))
* the round of QA after the Owner's round counts toward no cap ([22158c7](https://github.com/adrianeyre/ai-office/commit/22158c7c26734e3346fe28ebfdaeba6bbea03d0d))

## [2.2.0](https://github.com/adrianeyre/ai-office/compare/v2.1.0...v2.2.0) (2026-12-14)

### Features

* Plan Checks before a Batch's Kickoff, and Sweeps as Recurring Goals from the Recurring Goals card ([4c21a94](https://github.com/adrianeyre/ai-office/commit/4c21a94869fc85520219b1795fdae0c609011fbe))
* Premise Round on a Review Loop's first stall, the coder testing its premise before a second stall goes to the Owner ([79d832a](https://github.com/adrianeyre/ai-office/commit/79d832aa73f2cc890f9ba40ff1338487b7563f43))
* Proofs for blocking comments, checked on a throwaway copy before they count ([00bb64f](https://github.com/adrianeyre/ai-office/commit/00bb64f9216124b88e8ea5ab31565d285cecc0b0))
* Scorecard counts Unproven comments, Proofs that held, Plan Check findings and Premise Rounds ([7824f85](https://github.com/adrianeyre/ai-office/commit/7824f85d5b6b6d05024660e160d04a5b4c7948da))
* Sweeps, Sweep Recurring Goals and /verification-skill, with QA following the repository's verify Skill ([8083f2e](https://github.com/adrianeyre/ai-office/commit/8083f2e9cae6495fb64b1e7cc784d0b588ba519b))
* writing Skills, Sweep and verification Skill folders, Proofs setting, events and migration ([dd0ed34](https://github.com/adrianeyre/ai-office/commit/dd0ed34e16a557385bb905aff722d05348c6fb03))

## [2.1.0](https://github.com/adrianeyre/ai-office/compare/v2.0.3...v2.1.0) (2026-12-08)

### Features

* **db:** migrate the database in place as AI Office starts; a database from before 2.0.0 is recreated once (`pnpm db:reset`), then every schema change keeps its data ([cf83529](https://github.com/adrianeyre/ai-office/commit/cf835293d9f6c76ea9d35f1461443ae0923f58eb)), closes [#71](https://github.com/adrianeyre/ai-office/issues/71)
* **floors:** the Round Cap can be 1 to 100 and defaults to 10 (Floors still at the old default of 3 move to 10, other values are kept); stall detection can be turned off per Floor, and is on for every existing Floor ([ce61d67](https://github.com/adrianeyre/ai-office/commit/ce61d67c6e227f09e75e8ab41330be7e11c91e6c)), closes [#70](https://github.com/adrianeyre/ai-office/issues/70)

## [2.0.3](https://github.com/adrianeyre/ai-office/compare/v2.0.2...v2.0.3) (2026-12-02)

### Bug Fixes

* **gateway:** spread sessions across AI Accounts of one priority ([f3ea407](https://github.com/adrianeyre/ai-office/commit/f3ea407249c63f339d49915eefa0fead87e6aaa8))

## [2.0.2](https://github.com/adrianeyre/ai-office/compare/v2.0.1...v2.0.2) (2026-12-02)

### Bug Fixes

* **e2e:** answer the version check with the version under test ([a47c197](https://github.com/adrianeyre/ai-office/commit/a47c197f24667911dc68ed027e635b6cc8ac69d1))

## [2.0.1](https://github.com/adrianeyre/ai-office/compare/v2.0.0...v2.0.1) (2026-12-02)

### Bug Fixes

* **ci:** retry the Chromium install when a runner's apt misses the Ubuntu archive ([0f0f8dd](https://github.com/adrianeyre/ai-office/commit/0f0f8dd6471db8f386f046de96e394a180c074fc))

## [2.0.0](https://github.com/adrianeyre/ai-office/compare/v1.17.0...v2.0.0) (2026-11-30)

### ⚠ BREAKING CHANGES

* **db:** a database made from a different schema.sql is no longer
  migrated; it must be recreated (`pnpm db:reset` in development).

  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

### Code Refactoring

* **db:** drop the migrations; schema.sql is the whole schema again ([7f78745](https://github.com/adrianeyre/ai-office/commit/7f78745b1a600647b35920efa2ddbffa02347b18))

## [1.17.0](https://github.com/adrianeyre/ai-office/compare/v1.16.1...v1.17.0) (2026-11-27)

### Features

* Owner-only Paths, Scorecard records and Sizes at triage ([3f7541c](https://github.com/adrianeyre/ai-office/commit/3f7541c73e85007b57589edec9062392d16d1f22)), references [#55](https://github.com/adrianeyre/ai-office/issues/55) [#56](https://github.com/adrianeyre/ai-office/issues/56) [#57](https://github.com/adrianeyre/ai-office/issues/57)
* Recurring Goals, whose Plan waits for the Owner ([e9a9f5c](https://github.com/adrianeyre/ai-office/commit/e9a9f5cb5c404e98109afff31be25bdf4541b827)), references [#58](https://github.com/adrianeyre/ai-office/issues/58) [#61](https://github.com/adrianeyre/ai-office/issues/61)
* the Scorecard on Analytics and Agents' cards, and dispatch by Size ([c054ff8](https://github.com/adrianeyre/ai-office/commit/c054ff89f4ec9fa08460db1775b6d2e493569c1a)), references [#59](https://github.com/adrianeyre/ai-office/issues/59) [#60](https://github.com/adrianeyre/ai-office/issues/60) [#62](https://github.com/adrianeyre/ai-office/issues/62)

## [1.16.1](https://github.com/adrianeyre/ai-office/compare/v1.16.0...v1.16.1) (2026-11-25)

### Bug Fixes

* **git:** say what Git said when a command fails ([8ce124f](https://github.com/adrianeyre/ai-office/commit/8ce124fb6e242b3e534cb62b48012b7057b7f7c6))

## [1.16.0](https://github.com/adrianeyre/ai-office/compare/v1.15.0...v1.16.0) (2026-11-25)

### Features

* **db:** migrate a database from an earlier schema as the app starts ([0c056bd](https://github.com/adrianeyre/ai-office/commit/0c056bd993494ff56192e846d92155391d10d21e))
* **deploy:** pnpm redeploy builds, backs up, migrates and rolls back in one go ([54985a6](https://github.com/adrianeyre/ai-office/commit/54985a62994d1cb31045222ff4492f1c4092daa9))

## [1.15.0](https://github.com/adrianeyre/ai-office/compare/v1.14.0...v1.15.0) (2026-11-25)

### Features

* **db:** keep /guidelines sessions and their Guidelines, and the Floors suggested it ([887295e](https://github.com/adrianeyre/ai-office/commit/887295e812724c441fd761ddb8d4534e0ed4c6a1)), references [#42](https://github.com/adrianeyre/ai-office/issues/42)
* **db:** keep a /spec session's phase, drafts and approved documents ([8374a8a](https://github.com/adrianeyre/ai-office/commit/8374a8aba27687248bb7a7f6aff7413a02d72030)), references [#43](https://github.com/adrianeyre/ai-office/issues/43)
* **db:** keep each Floor's Hooks, their runs, and the head their push Hooks last saw ([1121080](https://github.com/adrianeyre/ai-office/commit/1121080608ab384102a6c8d0827bdeda02ad6931)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **db:** keep the Guideline versions the Owner approved, and those awaiting ([b2a7d5e](https://github.com/adrianeyre/ai-office/commit/b2a7d5ebdc43e06a730ccd8533b9f43aa9731c47)), references [#36](https://github.com/adrianeyre/ai-office/issues/36)
* **db:** keep the Guidelines Agents propose, per Floor, for the Owner ([2c89f5c](https://github.com/adrianeyre/ai-office/commit/2c89f5c115584c42a9edfe28dfcf3012f9b89467)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **events:** batch.approved names the Spec whose confirmed tasks approve it ([5ad8cbe](https://github.com/adrianeyre/ai-office/commit/5ad8cbea69ef7f6768db07e95a109af6170d0563)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **events:** every change to a Hook and every run of one, and the Spec a Batch's Plan was filed from ([bd7befb](https://github.com/adrianeyre/ai-office/commit/bd7befbae133f1db0fd5339c802b8720c50e25dc)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **events:** Guideline approved, awaiting approval and dismissed events ([2dcdc7b](https://github.com/adrianeyre/ai-office/commit/2dcdc7bbd7593650154d22e7dac9b9f66588ad4a)), references [#36](https://github.com/adrianeyre/ai-office/issues/36)
* **events:** guideline.proposed, naming an Agent's proposed Guideline by its hash ([2ded438](https://github.com/adrianeyre/ai-office/commit/2ded438821d4bd10a478eb0414d50b97f3cf09a6)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **github:** read who merged or pushed the commit that changed a file ([13918f5](https://github.com/adrianeyre/ai-office/commit/13918f5ecf37678e4678176cae449bdb27cba35e)), references [#36](https://github.com/adrianeyre/ai-office/issues/36)
* **orchestrator:** /guidelines writes the Floor's Guidelines in .agents/guidelines/, in one pull request ([0d1f6c8](https://github.com/adrianeyre/ai-office/commit/0d1f6c8aa4e632377d0e02d7f997599f8e9378f4)), references [#42](https://github.com/adrianeyre/ai-office/issues/42)
* **orchestrator:** /spec agrees a Spec phase by phase, committing each document as the Owner confirms it ([6aced14](https://github.com/adrianeyre/ai-office/commit/6aced145f1f92b5c19755a522109d3b2bd8b0d75)), references [#43](https://github.com/adrianeyre/ai-office/issues/43)
* **orchestrator:** /spec amend reopens an approved Spec at its requirements, the earlier documents loaded ([da079bd](https://github.com/adrianeyre/ai-office/commit/da079bd7d62c5815c6f0e8954c7e83e2aa41b0f7)), references [#48](https://github.com/adrianeyre/ai-office/issues/48)
* **orchestrator:** a 12,000-character prompt budget for an issue's Spec ([ede5c82](https://github.com/adrianeyre/ai-office/commit/ede5c82a459805e35856efb671ce4c58ae2d966e)), references [#46](https://github.com/adrianeyre/ai-office/issues/46)
* **orchestrator:** a Spec's Batch names its /spec session as its Plan is drafted ([069239e](https://github.com/adrianeyre/ai-office/commit/069239ed2c757f8d30c21b51e72f00508393e4d4)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **orchestrator:** a Spec's issue links the Spec, lists Meets: and quotes those criteria ([5744c9a](https://github.com/adrianeyre/ai-office/commit/5744c9a70bb584cadfdc076c2caa2383fd5a4c50)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **orchestrator:** a Spec's Wrap-up says where the merged work departs from its design.md ([43073c9](https://github.com/adrianeyre/ai-office/commit/43073c952080af5e9be959ae408186cfb4efa4f2)), references [#48](https://github.com/adrianeyre/ai-office/issues/48)
* **orchestrator:** choose each task's Guidelines by Stage, file pattern and label, within a 12,000-character budget ([6a3f042](https://github.com/adrianeyre/ai-office/commit/6a3f042867d9fd5e4d27ecc2f8d3f9cc948447ef)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **orchestrator:** configuration export and import carry each Floor's Hooks ([5c5e429](https://github.com/adrianeyre/ai-office/commit/5c5e4298dbb431fa280d58d2c45493fd68262048)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **orchestrator:** filing a Spec's issues starts its Batch in the tasks' order ([9585858](https://github.com/adrianeyre/ai-office/commit/9585858a23126e85465334accd69f23a61c77551)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **orchestrator:** give Agents only the Guideline versions the Owner approved ([df1d14e](https://github.com/adrianeyre/ai-office/commit/df1d14e15b993b0863caebb40bef1f41aede8b81)), references [#36](https://github.com/adrianeyre/ai-office/issues/36)
* **orchestrator:** give each Stage its Guidelines: mounted for sandboxes, quoted for reviewers ([37e92b7](https://github.com/adrianeyre/ai-office/commit/37e92b769307c0d3ab54cd4ca62ae3db977d0503)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **orchestrator:** give the coder and reviewers the Spec an issue was filed from, as approved ([a794c15](https://github.com/adrianeyre/ai-office/commit/a794c15c9f9759bd3d651e9749ab0d0f396fd279)), references [#46](https://github.com/adrianeyre/ai-office/issues/46)
* **orchestrator:** Hooks have an Agent run a Skill on the Floor events the Owner chose ([c6561c6](https://github.com/adrianeyre/ai-office/commit/c6561c6fa38bb1eedfdabd5348be0753be79e367)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **orchestrator:** intake makes a guideline:<name> label for each manual Guideline ([0867cd6](https://github.com/adrianeyre/ai-office/commit/0867cd6d20e36f8764fb2bb470d329a83cbc7571)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **orchestrator:** keep proposed Guidelines per Floor, and let the Owner open one as a pull request or reject it ([72b2d9e](https://github.com/adrianeyre/ai-office/commit/72b2d9ec95267bc18321cd883f4226e583654155)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **orchestrator:** list a Floor's Guidelines for its admin, approve and dismiss ([f43a9b3](https://github.com/adrianeyre/ai-office/commit/f43a9b3d5c671faf38c3c2377135e30c23b82a0d)), references [#37](https://github.com/adrianeyre/ai-office/issues/37)
* **orchestrator:** QA proves each Acceptance Criterion of an issue filed from a Spec ([be9effd](https://github.com/adrianeyre/ai-office/commit/be9effd90484f46e2665e389f8ebdbde097c6f10)), references [#47](https://github.com/adrianeyre/ai-office/issues/47)
* **orchestrator:** read a Floor's Guidelines from its default branch ([cfe1445](https://github.com/adrianeyre/ai-office/commit/cfe144587c86acb94da32b5706b62b920d56d273)), references [#35](https://github.com/adrianeyre/ai-office/issues/35)
* **orchestrator:** read each Acceptance Criterion's result from QA's report ([5b3d31c](https://github.com/adrianeyre/ai-office/commit/5b3d31c8106eb9acd56e0b78819b3f444b778d45)), references [#47](https://github.com/adrianeyre/ai-office/issues/47)
* **orchestrator:** read the Guideline an Agent proposes, and keep it from later Agents ([0924e10](https://github.com/adrianeyre/ai-office/commit/0924e1082425f88da42541d11823d890dbfc6ef9)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **orchestrator:** refuse "confirm requirements" while any Acceptance Criterion fails, naming each and why ([064d59c](https://github.com/adrianeyre/ai-office/commit/064d59c6aa645d4f4eddc60848d27ad242ac46bb)), references [#44](https://github.com/adrianeyre/ai-office/issues/44)
* **orchestrator:** suggest /guidelines once to a Floor that has never had Guidelines ([b472f9c](https://github.com/adrianeyre/ai-office/commit/b472f9c872f5c2381dbc6ab532ccddbbc746378f)), references [#42](https://github.com/adrianeyre/ai-office/issues/42)
* **orchestrator:** the Manager's triage, Plan and chat follow the always Guidelines ([03af4bb](https://github.com/adrianeyre/ai-office/commit/03af4bb7c0a17cd30d7a0548a52697e77a178c14)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **orchestrator:** the Merge Policy sends an Agent's Guideline or Spec change to the Owner, saying why ([eba24ba](https://github.com/adrianeyre/ai-office/commit/eba24ba1389bc32fdd0d4fbe8bf562fdbc8e9d32))
* **orchestrator:** triage takes an issue filed from a Spec as clear, asking no model ([0973e9c](https://github.com/adrianeyre/ai-office/commit/0973e9ce355ff2d0a62ced0137609bd3a9f9a430)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **server:** a Spec's issues start their Batch, and triage asks no model of them ([bd128fa](https://github.com/adrianeyre/ai-office/commit/bd128fa68ca274764b4bbec393decd273430e210)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **server:** GET a Floor's Guidelines, approve and dismiss the version seen ([c653f91](https://github.com/adrianeyre/ai-office/commit/c653f91b5fb10aa3c79e16272409480de78479d7)), references [#37](https://github.com/adrianeyre/ai-office/issues/37)
* **server:** give every task its Guidelines ([1b13692](https://github.com/adrianeyre/ai-office/commit/1b136923750ed042a566c2acab18744c0787b669)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **server:** list a Floor's proposed Guidelines, open one as a pull request, or reject it ([5b06064](https://github.com/adrianeyre/ai-office/commit/5b060646c58f669c6e88edd6fd88faa76c085824)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **server:** QA reads an issue's Spec from its /spec session ([13abbf2](https://github.com/adrianeyre/ai-office/commit/13abbf272ade8c18034f73205a50696440a29972)), references [#47](https://github.com/adrianeyre/ai-office/issues/47)
* **server:** settle each Floor's Guidelines at intake and before each task ([79b3dd0](https://github.com/adrianeyre/ai-office/commit/79b3dd061555e002e945fd8dad023369125ff041)), references [#36](https://github.com/adrianeyre/ai-office/issues/36)
* **server:** the coder and reviewers read an issue's Spec from its /spec session ([54b3aec](https://github.com/adrianeyre/ai-office/commit/54b3aec5dc05844273185cdad966be3bf6c476b6)), references [#46](https://github.com/adrianeyre/ai-office/issues/46)
* **server:** the Owner lists, adds, changes, deletes and runs a Floor's Hooks now ([fe3d2f0](https://github.com/adrianeyre/ai-office/commit/fe3d2f01fa5f6f60f7605d442b34470d20278c8e)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **server:** the Wrap-up reads an issue's Spec from its /spec session ([2daca63](https://github.com/adrianeyre/ai-office/commit/2daca6368c36c17f15d6b7fde2e23119546f160e)), references [#48](https://github.com/adrianeyre/ai-office/issues/48)
* **shared:** "file the issues of session N in one PR", and tasks.md links each task's issue ([7ab6976](https://github.com/adrianeyre/ai-office/commit/7ab69763ef2285707a82e733ec7580947ea5f8a9)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **shared:** /guidelines starts a Grilling Session that writes the Floor's Guidelines ([c0f0aa5](https://github.com/adrianeyre/ai-office/commit/c0f0aa5ae0fcaa0d1efecc0effe804edb24ac8ea)), references [#42](https://github.com/adrianeyre/ai-office/issues/42)
* **shared:** /spec starts a Grilling Session that agrees a Spec in three phases ([bd0ebfc](https://github.com/adrianeyre/ai-office/commit/bd0ebfc9f4c0eaaaae9501abcf5dd390f0b54203)), references [#43](https://github.com/adrianeyre/ai-office/issues/43)
* **shared:** a Hook's trigger, filters, action and limits, and its API ([12284b9](https://github.com/adrianeyre/ai-office/commit/12284b9a7dac866bbf8b695d110f8ba1a3837d22)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **shared:** a Wrap-up's design checks, and /spec amend <slug> ([9a70924](https://github.com/adrianeyre/ai-office/commit/9a709241ad808a52fb7de03f4f1cab8c97974e88)), references [#48](https://github.com/adrianeyre/ai-office/issues/48)
* **shared:** check each Acceptance Criterion's form and id in plain code ([d02e827](https://github.com/adrianeyre/ai-office/commit/d02e827789fb9b4c9d6fb7301befec37e0e48668)), references [#44](https://github.com/adrianeyre/ai-office/issues/44)
* **shared:** guideline:<name> labels, the Guidelines' mount and budget, and guideline.over_budget ([cd12003](https://github.com/adrianeyre/ai-office/commit/cd1200323d0d93035f0215f02019d3be2b06229c)), references [#38](https://github.com/adrianeyre/ai-office/issues/38)
* **shared:** parse and validate a Guideline's front matter, name and length ([bf71529](https://github.com/adrianeyre/ai-office/commit/bf715291101e8e191d4a933c24039c450f1f3afa)), references [#35](https://github.com/adrianeyre/ai-office/issues/35)
* **shared:** the API of the Guidelines Agents propose: their list, open and reject ([6cc4e9a](https://github.com/adrianeyre/ai-office/commit/6cc4e9abc39f49158ef09844907b5feb07b61fa7)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **shared:** the Guidelines card's API: its list, the version named, and errors ([048cd4c](https://github.com/adrianeyre/ai-office/commit/048cd4cc4ac9bb314b3b45521da525578abc7a40)), references [#37](https://github.com/adrianeyre/ai-office/issues/37)
* **web:** a /guidelines session shows its Guidelines in place of the PRD's outline, and no issues ([1863d02](https://github.com/adrianeyre/ai-office/commit/1863d02480ac64feb1143c382df524d2644ffeef)), references [#42](https://github.com/adrianeyre/ai-office/issues/42)
* **web:** a /spec session shows its phase and each document of its Spec ([b1e4454](https://github.com/adrianeyre/ai-office/commit/b1e44544ee8c1325297b55e9adc07fe4ebc7bb61)), references [#43](https://github.com/adrianeyre/ai-office/issues/43)
* **web:** put the AI Accounts section at the top of AI Settings ([36561fd](https://github.com/adrianeyre/ai-office/commit/36561fd3ae0b77a0d4c68ce0d49453b3668046ee))
* **web:** the Activity Feed says a Plan was approved by a Spec's confirmed tasks ([8971689](https://github.com/adrianeyre/ai-office/commit/8971689c49e24dce01377e2a8652bf8eeacf6be3)), references [#45](https://github.com/adrianeyre/ai-office/issues/45)
* **web:** the Floor admin's Guidelines card, with Approve and Dismiss ([a88574d](https://github.com/adrianeyre/ai-office/commit/a88574d004007867b0d8550edc245211e5b6c557)), references [#37](https://github.com/adrianeyre/ai-office/issues/37)
* **web:** the Floor admin's Hooks card: add, edit, turn off, run now and delete a Hook ([c85b4b9](https://github.com/adrianeyre/ai-office/commit/c85b4b989c5ef27bed62fe40754764f04ec4b7db)), references [#49](https://github.com/adrianeyre/ai-office/issues/49)
* **web:** the Guidelines card shows what Agents proposed, to open as a pull request or reject ([c8d0150](https://github.com/adrianeyre/ai-office/commit/c8d015061d1471dbc87e3be9a3962c1f726c0865)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **web:** the whiteboard's Wrap-up lists where the merged work departs from its Spec's design ([817f0bf](https://github.com/adrianeyre/ai-office/commit/817f0bfa721b3806420efdb13040fbfed9c59699)), references [#48](https://github.com/adrianeyre/ai-office/issues/48)

### Bug Fixes

* **ci:** give ESLint an 8 GB heap, and count the Activity Feed apart from the Guidelines suggestion ([6b0d256](https://github.com/adrianeyre/ai-office/commit/6b0d25641fb5bf5912031257a6c64de8c1081992))
* **gateway:** start new sessions on the account that has spent least for its weight ([c3fdf59](https://github.com/adrianeyre/ai-office/commit/c3fdf5994cb8b23ef6d538eaf891dcd3ce926cfc))
* **orchestrator:** a proposal opened while GitHub is not set up is refused as such ([e5f0247](https://github.com/adrianeyre/ai-office/commit/e5f0247c6c55bd899e6e879bce81582a3ddaaa58)), references [#41](https://github.com/adrianeyre/ai-office/issues/41)
* **templates:** let the word lint allow "check" and "rule" in their everyday sense ([b35eb60](https://github.com/adrianeyre/ai-office/commit/b35eb608f31fe9e5cdc7eab85a294568d900588e))

## [1.14.0](https://github.com/adrianeyre/ai-office/compare/v1.13.0...v1.14.0) (2026-11-24)

### Features

* **web:** lead each AI Account with a priority badge ([7cc1041](https://github.com/adrianeyre/ai-office/commit/7cc1041f0284575b25006d91c4815bb40fb67cb3))

## [1.13.0](https://github.com/adrianeyre/ai-office/compare/v1.12.0...v1.13.0) (2026-11-21)

### Features

* **gateway:** per-key Browser access for Owner tool API keys ([c405b3b](https://github.com/adrianeyre/ai-office/commit/c405b3bfde818160e28ae14b4f875deafb7a1ac8))

### Bug Fixes

* **gateway:** send a browser page's Origin, Referer and Sec-* headers to no AI Provider ([6220e7f](https://github.com/adrianeyre/ai-office/commit/6220e7f60a039e5f9fa4f153ecbd8c18908a44b5))

## [1.12.0](https://github.com/adrianeyre/ai-office/compare/v1.11.0...v1.12.0) (2026-11-16)

### Features

* **gateway:** per-key AI Providers for Owner tool API keys ([0921cfe](https://github.com/adrianeyre/ai-office/commit/0921cfeea7cec8996aeaeb04513c7f68d10783ea))

## [1.11.0](https://github.com/adrianeyre/ai-office/compare/v1.10.0...v1.11.0) (2026-11-16)

### Features

* **gateway:** per-key Token Caps for Owner tool API keys, with unlimited ([fd76588](https://github.com/adrianeyre/ai-office/commit/fd76588a794775d1cf426f6c1f8e92361d6adbcd))

## [1.10.0](https://github.com/adrianeyre/ai-office/compare/v1.9.0...v1.10.0) (2026-11-15)

### Features

* **gateway:** weight load balancing by priority across all accounts ([04524cb](https://github.com/adrianeyre/ai-office/commit/04524cb3f9a7469db089aa123b7eb0363dbeb156))

## [1.9.0](https://github.com/adrianeyre/ai-office/compare/v1.8.1...v1.9.0) (2026-11-14)

### Features

* **events:** mark a Plan approved by the Owner's request in Manager chat ([0212b08](https://github.com/adrianeyre/ai-office/commit/0212b08b916f0da0d023173268b716760bce24ba))
* **manager:** let a chat request or /goal work existing issues and start at once ([ddf1d48](https://github.com/adrianeyre/ai-office/commit/ddf1d48b9b84a53ae8acf5180d0da0caf3d6b954))
* **skills:** refuse a Skill named goal, the chat's built-in command ([9e596f1](https://github.com/adrianeyre/ai-office/commit/9e596f10f61f2f59e88bb9bd44ccd4b2cace3426))
* **web:** offer /goal in the Manager chat's autocomplete and hint ([9968e0f](https://github.com/adrianeyre/ai-office/commit/9968e0f80c3b9d873223331f39cc99293453d817))
* **web:** search for a repository by name while GitHub is still listing them ([065f763](https://github.com/adrianeyre/ai-office/commit/065f763be4c6377239e6f110f6505c345bce3342))

### Bug Fixes

* **manager:** don't read "don't put them in one PR" as asking for one ([1acf0eb](https://github.com/adrianeyre/ai-office/commit/1acf0eb752268d9b3171214cf535fe23288cc42e))
* **sandcastle:** fetch the issue body, not only its comments ([e49b955](https://github.com/adrianeyre/ai-office/commit/e49b9557be17e6c714d473e1289664c48972ff2a))

## [1.8.1](https://github.com/adrianeyre/ai-office/compare/v1.8.0...v1.8.1) (2026-11-13)

### Bug Fixes

* **web:** keep three at 0.186 until n8ao's fix for r187 can be installed ([0ca9179](https://github.com/adrianeyre/ai-office/commit/0ca9179eb3f185bf01ea84c29a921081aee49415))

## [1.8.0](https://github.com/adrianeyre/ai-office/compare/v1.7.0...v1.8.0) (2026-11-12)

### Features

* **web:** check for a newer version the first time AI Office opens each day, and bring the Cookie Policy up to date ([e76f19e](https://github.com/adrianeyre/ai-office/commit/e76f19e736c45a133a035112379697ae7e0afa6f))

### Bug Fixes

* **gateway:** send a Model to the AI Provider that hosts it, never quietly to a compatible endpoint ([30c4c1c](https://github.com/adrianeyre/ai-office/commit/30c4c1c496c6f8075ada1fd61f217328b7be9b47))
* **web:** line up the collapsed menu's status dot, and keep Sign out at the menu's foot ([99c97ce](https://github.com/adrianeyre/ai-office/commit/99c97ce5032a79ead956bf2444c950106531be09))

## [1.7.0](https://github.com/adrianeyre/ai-office/compare/v1.6.0...v1.7.0) (2026-11-12)

### Features

* **connections:** write the Google Sheets work log's cost in the office's currency ([7f0fab9](https://github.com/adrianeyre/ai-office/commit/7f0fab9d27f23e294d9fff1866e19e6221de2131))
* **settings:** show every cost in the office's currency, British pounds by default ([06e88aa](https://github.com/adrianeyre/ai-office/commit/06e88aa496d60163026558e00c8501d3e0554422))
* **settings:** take Model prices in the office's currency too, and drop the last dollar-only text ([8639ce2](https://github.com/adrianeyre/ai-office/commit/8639ce2a2627986343b84d9af2db9f5f9cb3fca8))
* **web:** show a spinner, a progress bar and what is happening whenever the Owner waits on the server ([5b564b1](https://github.com/adrianeyre/ai-office/commit/5b564b137e39d6296e547747d05c9a829b7984cf))

### Bug Fixes

* **e2e:** keep the end-to-end tests off the internet, and cover the currency in a browser ([837e9ca](https://github.com/adrianeyre/ai-office/commit/837e9ca4999754b53c57fee127d78b80137fa87d))
* **gateway:** serve Owner tools given a /v1 base URL, list Models, and say why a subscription refuses ([bbbccb4](https://github.com/adrianeyre/ai-office/commit/bbbccb46e1d924f89c170f6ccce598a181a796da))

## [1.6.0](https://github.com/adrianeyre/ai-office/compare/v1.5.0...v1.6.0) (2026-11-06)

### Features

* **site:** add a sitemap, robots.txt, llms.txt, structured data and full link previews ([5d8dc8a](https://github.com/adrianeyre/ai-office/commit/5d8dc8ad7d439fc2f5dd11b2e441bf94cf303e44))

## [1.5.0](https://github.com/adrianeyre/ai-office/compare/v1.4.2...v1.5.0) (2026-11-03)

### Features

* **memory:** cap the memory and Skills injected into Agent prompts ([bfb7b66](https://github.com/adrianeyre/ai-office/commit/bfb7b660de934e424cc93c542adccfc8a3c9d0ac)), closes [#20](https://github.com/adrianeyre/ai-office/issues/20)
* **qa:** retry once when a QA report or design review cannot be parsed ([88595c4](https://github.com/adrianeyre/ai-office/commit/88595c4cee58aeff600c1c8e678e356917a9b04a)), closes [#18](https://github.com/adrianeyre/ai-office/issues/18)
* **review:** size the reviewer's diff limit from the model's context window ([fb51dd7](https://github.com/adrianeyre/ai-office/commit/fb51dd7492727d81a4c8a248c1a4f72db1237057)), closes [#17](https://github.com/adrianeyre/ai-office/issues/17)
* **site:** overhaul the website with stageshow product demos ([e198fbf](https://github.com/adrianeyre/ai-office/commit/e198fbf1dd23e6dd233b4aec266211a088ed80a1))
* **templates:** add a built-in Local Floor template for Ollama and other local models ([0552c31](https://github.com/adrianeyre/ai-office/commit/0552c316b06fab7772a481c45366fdaa3d052e70)), closes [#19](https://github.com/adrianeyre/ai-office/issues/19)
* **watchdog:** make the stall timeout and sandbox time limit configurable ([b116e09](https://github.com/adrianeyre/ai-office/commit/b116e09ef7aec1bcc8655fae728b4ca63f5d78c6)), closes [#16](https://github.com/adrianeyre/ai-office/issues/16)

### Bug Fixes

* **docker:** copy the website's manifest before installing ([71660b9](https://github.com/adrianeyre/ai-office/commit/71660b94e2bd2188bc484725eab35a86e4e7bffd))
* **merge:** judge a Batch's pull request body by its reviewers' diff limit ([14000bf](https://github.com/adrianeyre/ai-office/commit/14000bfa04450d435c0389ce8f5d81ccf34d8fe4)), closes [#17](https://github.com/adrianeyre/ai-office/issues/17)
* **site:** take the demos off their plates and settle the bento tiles ([21c5fd5](https://github.com/adrianeyre/ai-office/commit/21c5fd53aaac6fa1456a91bdf5f4b378788955af))

## [1.4.2](https://github.com/adrianeyre/ai-office/compare/v1.4.1...v1.4.2) (2026-10-20)

### Reverts

* Revert "feat(dev): run every pnpm dev service in Docker, at ai-office.localhost" ([1cd5886](https://github.com/adrianeyre/ai-office/commit/1cd588608329ff5c868d7e5cb45dcceacfc28fa2))
* Revert "feat(dev): serve pnpm dev over HTTPS at https://ai-office.localhost" ([3f1366e](https://github.com/adrianeyre/ai-office/commit/3f1366e04f8390dd05087aa71ec20185fd927fd3))
* Revert "fix(dev): run pnpm dev on Windows with the sandbox directory in Docker Desktop's VM" ([e1c712c](https://github.com/adrianeyre/ai-office/commit/e1c712c24a0cfa9c74c8534412ab9e53c1805902))

## [1.4.1](https://github.com/adrianeyre/ai-office/compare/v1.4.0...v1.4.1) (2026-10-20)

### Bug Fixes

* **dev:** run pnpm dev on Windows with the sandbox directory in Docker Desktop's VM ([9395526](https://github.com/adrianeyre/ai-office/commit/9395526d24f58edd0bb6aaaf16957e44f145808c))

## [1.4.0](https://github.com/adrianeyre/ai-office/compare/v1.3.0...v1.4.0) (2026-10-20)

### Features

* **dev:** serve pnpm dev over HTTPS at https://ai-office.localhost ([17ad8e7](https://github.com/adrianeyre/ai-office/commit/17ad8e72117c6623dad443b19d211366738d78c4))

## [1.3.0](https://github.com/adrianeyre/ai-office/compare/v1.2.0...v1.3.0) (2026-10-20)

### Features

* **dev:** run every pnpm dev service in Docker, at ai-office.localhost ([2bae9cd](https://github.com/adrianeyre/ai-office/commit/2bae9cd67af2da08b7b460a0881b8b75b0811ce1))
* **sandcastle:** forward the env of ~/.claude/settings.json into the sandbox ([8c5f005](https://github.com/adrianeyre/ai-office/commit/8c5f005b4275dbbd62d69003e662b24ef850b14a))

## [1.2.0](https://github.com/adrianeyre/ai-office/compare/v1.1.2...v1.2.0) (2026-10-19)

### Features

* Gemini subscriptions through Google sign-in, and coding-plan keys for Z.ai, MiniMax, Kimi and Qwen ([00d8219](https://github.com/adrianeyre/ai-office/commit/00d8219b91aed525160713264f2f494867f59e0d))

## [1.1.2](https://github.com/adrianeyre/ai-office/compare/v1.1.1...v1.1.2) (2026-10-19)

### Bug Fixes

* a Claude subscription's 5-hour usage shows again when no window is running ([0298b04](https://github.com/adrianeyre/ai-office/commit/0298b0465a8a13b6c7746d91a3536c51693484ac))

## [1.1.1](https://github.com/adrianeyre/ai-office/compare/v1.1.0...v1.1.1) (2026-10-17)

### Bug Fixes

* a ChatGPT sign-in on a remote AI Office says its localhost page will not load, and to paste its address ([5e0de6e](https://github.com/adrianeyre/ai-office/commit/5e0de6eb58831ee3b1877def6e5e0d8be6c01c4b))
* **a11y:** the menu's page divider always has an aria-valuenow ([d4a55b4](https://github.com/adrianeyre/ai-office/commit/d4a55b4da5cb20e59c0575a748a043532cea9db5))
* **security:** the Sandcastle git guard and the pen-test scripts are executable ([7890bd7](https://github.com/adrianeyre/ai-office/commit/7890bd7b1e0e371f6005bb86a7d9b121ec6cc6b9))

## [1.1.0](https://github.com/adrianeyre/ai-office/compare/v1.0.0...v1.1.0) (2026-10-17)

### Features

* a live Overview, with issue titles, each sandbox's latest step and filters ([34d3eaf](https://github.com/adrianeyre/ai-office/commit/34d3eaf7d006d4c2be489fcf1cdcabc099a7af48))
* an Overview of every Agent and Manager at work, each stoppable ([49a17fb](https://github.com/adrianeyre/ai-office/commit/49a17fb799474211d2a5fc6af1c95fbd9b05a376))
* find, filter and page the repositories in Add a Floor ([d858571](https://github.com/adrianeyre/ai-office/commit/d858571bfc5093602e13090c602a1cc9bb52dedc))
* the line above Sign out drags to make the menu's pages shorter ([032f20f](https://github.com/adrianeyre/ai-office/commit/032f20f5cec6cd7e7f6a42c35124b939dcb79731))

### Bug Fixes

* name the missing read-only token when adding an access token ([a7a682c](https://github.com/adrianeyre/ai-office/commit/a7a682c95eb0d1f3afc7c3507d003d9ad0a74898))
* removing a Floor ends everything it was doing ([a6168fc](https://github.com/adrianeyre/ai-office/commit/a6168fc0e3bec21997dba50aaa8693ddc672a14f))

## 1.0.0 (2026-10-15)

### Features

* Initial commit ([5685b2a](https://github.com/adrianeyre/ai-office/commit/5685b2ae0c9ca7b6929e70e0211aab9392385a63))

## 1.0.0
