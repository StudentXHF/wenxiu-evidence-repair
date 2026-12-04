---
name: independent-evidence-gate
description: Evaluate trusted host public and held-out acceptance evidence before declaring an agent-generated change successful.
---

Use this capability at the final acceptance boundary, after candidate generation has stopped. The gate implementation and its requirements are described in README.md.

1. Obtain the fixed required check list from the trusted evaluator, never the candidate.
2. Run public checks. If they fail, do not run this final gate as a success claim.
3. Stop candidate generation, then run held-out checks against new host-controlled data.
4. Verify protected files and prepare the input JSON defined by README.md.
5. Call `node cli.mjs` with that JSON on stdin. Treat only exit 0 and `passed:true` as acceptance.
6. Preserve failed evidence. Do not send hidden evidence to the repair agent for another attempt.

This asset is publicly available in https://github.com/StudentXHF/wenxiu-evidence-repair under MIT. The related feature proposal is https://github.com/openJiuwen-ai/agent-core/issues/3378. It has not been published to Agentic Hub or merged upstream; an open proposal does not establish community acceptance.
