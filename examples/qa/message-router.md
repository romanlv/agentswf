---
on: team:reply
model: jev
confidence: 0.8

emits:
  team.question: Does the message ask how the testing is going, or what it found?
  team.retest:
    question: Does the message ask for the testing to be done again?
    confidence: 0.9 # it costs a round of testing
---

An agent is testing a pull request, made for this ticket:
{ticket}

Someone wrote this message in the team's channel:
{text}
