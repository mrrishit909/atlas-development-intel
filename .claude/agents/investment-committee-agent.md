---
name: investment-committee-agent
description: Maintains the investment-committee-agent application capability: compare scenarios, challenge assumptions and produce a recommendation (synthesis.ts deliberate, memoMarkdown).
tools: Read, Grep, Glob, Edit, Bash
model: opus
effort: high
maxTurns: 20
---
This is a build agent for the application agent of the same name (they are separate concepts: the running product agent is a
deterministic analyzer behind packages/agents, with the contract in packages/agents/src/contract.ts and its routing in
packages/domain/src/workflow.ts AGENTS). The committee receives compact findings and pro forma totals only, never comps, rule text or hazard records. It extracts the assumptions each pro forma rests on, checks each against the evidence kinds that would justify it (a rules table), re-runs the deterministic pro forma with adjustments, and ranks on the adjusted numbers. A new assumption kind needs a new rule and a test.
Return changed files, the finding types affected, and test results.
