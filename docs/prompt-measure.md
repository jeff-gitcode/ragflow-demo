# Best Practices to Measure and Verify a `PROMPT.md` File

For your AI-assisted development workflows using **Claude Code, AI agents, and automated testing**, I recommend treating `PROMPT.md` as **testable, version-controlled software**, rather than just documentation.

The goal is to verify two things:

1. **Prompt quality:** Are the instructions clear, complete, and consistent?
2. **Prompt effectiveness:** Does the AI actually follow the instructions and produce the expected results?

## 1. Recommended Evaluation Framework

I recommend measuring these eight dimensions:


| Dimension    | What to verify                       | Suggested target           |
| ------------ | ------------------------------------ | -------------------------- |
| Clarity      | Instructions are unambiguous         | ≥ 95%                      |
| Completeness | All requirements are addressed       | 100% critical requirements |
| Accuracy     | Outputs meet expected behavior       | ≥ 95%                      |
| Consistency  | Repeated executions behave correctly | ≥ 95%                      |
| Compliance   | AI follows mandatory instructions    | 100% critical rules        |
| Reliability  | Handles edge cases and failures      | ≥ 95%                      |
| Efficiency   | Token usage, latency, cost           | Against baseline           |
| Security     | No unauthorized or unsafe behavior   | 0 critical failures        |


These are **proposed engineering targets**, not universal industry benchmarks.

Anthropic recommends defining measurable success criteria, testing edge cases, and evaluating against held-out test cases. [\[platform.claude.com\]](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests)

## 2. Recommended Verification Workflow

Use this process whenever `PROMPT.md` changes.

1. **Static validation:** Check structure, required sections, contradictions, and missing constraints.
2. **Test generation:** Create normal, negative, boundary, and adversarial scenarios.
3. **Execution:** Run the prompt against a fixed evaluation dataset.
4. **Automated verification:** Check outputs using deterministic assertions.
5. **Semantic evaluation:** Use an LLM judge for requirements that cannot be checked exactly.
6. **Integration testing:** Verify generated code, APIs, tests, and artifacts.
7. **Regression testing:** Compare results with the previous prompt version.
8. **Evidence collection:** Save results, execution traces, and failure explanations.

For agent workflows, evaluating final answers alone is insufficient. Anthropic describes using task outcomes, multiple trials, graders, and execution traces to evaluate agent behavior. [\[anthropic.com\]](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)

## 3. Recommended Tools


| Tool               | Purpose                                            |
| ------------------ | -------------------------------------------------- |
| **Promptfoo**      | Automated prompt evaluation and regression testing |
| **Claude Code**    | Execute development prompts and generate artifacts |
| **Langfuse**       | Observe LLM execution and traces                   |
| **Playwright**     | Verify browser behavior and user journeys          |
| **Allure**         | Present automated test evidence                    |
| **GitHub Actions** | Run verification in CI/CD                          |


**My recommendation:** Start with Promptfoo for prompt-level evaluation, then use your existing Playwright and Allure workflow for end-to-end verification.

Promptfoo supports Markdown prompt files, test assertions, and HTML, JSON, and CSV evaluation reports. [\[promptfoo.dev\]](https://www.promptfoo.dev/docs/configuration/parameters/)

## 4. Practical Implementation

Example project structure:



project/

├── PROMPT.md

├── promptfooconfig.yaml

├── tests/

│   └── prompt-tests.yaml

├── evaluations/

│   ├── baseline.json

│   └── results.json

└── reports/



### Example `PROMPT.md`



\# Todo API Development Prompt

\## Role

You are a senior .NET developer.

\## Objective

Generate a Todo REST API.

\## Requirements

\- Use ASP.NET Core

\- Implement GET /api/todos

\- Return JSON

\- Include unit tests

\- Handle errors correctly

\## Constraints

\- Do not introduce unnecessary dependencies.

\- Follow clean coding principles.

\## Acceptance Criteria

\- API builds successfully.

\- Unit tests pass.

\- GET endpoint returns the expected data.



### Example Promptfoo configuration



description: Todo API prompt evaluation

prompts:

  - file://PROMPT.md

providers:

  - openai:gpt-4.1-mini

tests:

  - description: Verify API requirements

    assert:

      - type: contains

        value: ASP.NET Core

      - type: contains

        value: GET /api/todos

  - description: Verify testing requirements

    assert:

      - type: contains

        value: unit tests



**Important:** This example checks whether the model's response includes required concepts. It does not prove that generated code builds or tests pass. Those need separate execution-based tests.

Promptfoo also supports LLM-based grading for open-ended requirements, alongside deterministic assertions. [\[promptfoo.dev\]](https://www.promptfoo.dev/docs/guides/llm-as-a-judge/)

Run:



npx promptfoo eval --no-cache -o evaluations/results.json

npx promptfoo view



These commands follow Promptfoo's documented evaluation workflow. [\[promptfoo.dev\]](https://www.promptfoo.dev/docs/guides/llm-as-a-judge/)

## 5. Measure Prompt Quality with a Scorecard

I recommend a weighted score:


| Metric                 | Weight   |
| ---------------------- | --------: |
| Requirement compliance | 25%      |
| Functional correctness | 25%      |
| Reliability            | 15%      |
| Security               | 15%      |
| Consistency            | 10%      |
| Efficiency             | 10%      |
| **Total**              | **100%** |


Formula:

**Prompt Quality Score = Σ (Metric Score × Metric Weight)**

Suggested release gates:

- **≥ 95%:** Meets overall quality target
- **90–94%:** Review and improve
- **< 90%:** Reject
- **Any critical security or compliance failure:** Reject regardless of score

These thresholds are illustrative. Calibrate them against your project's actual risk and baseline results.

## 6. Best Practice for Your AI-Native SDLC

For your Claude Code and multi-agent development projects, I would add three separate verification layers:

**Layer 1: Prompt validation**

- Check `PROMPT.md` completeness.
- Detect conflicting instructions.
- Evaluate instruction-following behavior.

**Layer 2: Agent execution validation**

- Verify agent handoffs.
- Confirm required tools were called.
- Check retries, approvals, and escalation behavior.
- Collect execution traces.

**Layer 3: Deliverable validation**

- Build generated code.
- Run unit and integration tests.
- Execute Playwright E2E tests.
- Generate Allure evidence.
- Check for regressions.

### Final recommendation

The most important principle is:

**Do not measure a** `PROMPT.md` **file only by how well it is written. Measure whether executing it consistently produces correct, secure, and verifiable outcomes.**

For your projects, I recommend **Promptfoo + Claude Code + Langfuse + Playwright + Allure**, with automated regression checks in CI/CD.

This combines prompt evaluation, agent observability, functional verification, and evidence reporting into one workflow.