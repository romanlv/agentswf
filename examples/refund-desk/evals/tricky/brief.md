# Improve the refund desk's decisions

The workflow is `refund-desk/workflow.ts`. Its decide stage prompts an agent with the shop's policy
and the order; code acts on the decision.

Change how the prompt states the policy and frames the decision, so the agent applies the policy
as written more reliably. Do not change what the policy refunds or declines, the decision's
schema, or the model. The loop's entry says which files a try may edit.
