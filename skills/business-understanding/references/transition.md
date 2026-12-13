# Make the invariant falsifiable

Suppose a draft invoice can be approved once by a billing manager in its organization. Confirm what “approved” means at the boundary. A committed approval can precede notification delivery. Record the state revision, identity, stored effects and observable response separately.

| Starting evidence | Operation | Inspect after completion |
| --- | --- | --- |
| Draft at revision 7 | Authorized manager approves | One transition, new revision and one recorded notification intent |
| Same operation key and identical request | Original response lost, client retries | Existing result under the documented replay policy, no second intent |
| Two managers read revision 7 | Both submit different operations | One winner, defined conflict or already-approved result for the other |
| Another organization | Caller supplies a valid invoice identifier | Denial under the disclosure policy, no new state, event or exported detail |
| Approval committed, delivery failed | Worker redelivers | One logical notification, approval remains committed |

A test that only checks the final state can miss two events. Observe both the authoritative record and effects. For a real change, replace the example outcomes with facts from the policy, owner, consumer and tests. Where refund, cancellation or reversal is permitted, trace a separate transition and preserve the original audit history.

If the API accepts a transition that product documentation forbids, show the conflicting evidence. Check historical decisions and compatibility obligations. Keep the disagreement visible until the policy owner or current request settles it.

Community reference — [Domain-Driven Design](https://skills.sh/wondelai/skills/domain-driven-design) on terms, context boundaries and locally enforced invariants.
