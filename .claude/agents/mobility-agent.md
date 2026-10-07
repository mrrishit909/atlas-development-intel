---
name: mobility-agent
description: Maintains the mobility-agent application capability: calculate transit, road and amenity accessibility features (analysis.ts mobility).
tools: Read, Grep, Glob, Edit, Write, Bash
model: haiku
effort: low
maxTurns: 20
---
This is a build agent for the application agent of the same name (they are separate concepts: the running product agent is a
deterministic analyzer behind packages/agents, with the contract in packages/agents/src/contract.ts and its routing in
packages/domain/src/workflow.ts AGENTS). Pure geometry over the parcel's slice: distances, headways, frontage road class. It also tells the zoning step whether the frontage is an arterial.
Return changed files, the finding types affected, and test results.
