# Webhook Contract Studio

Replay the same deliveries against a current and proposed webhook mapping. See exactly which fields changed, which deliveries stopped passing validation, and which deliveries would be newly accepted.

[Download the standalone HTML app](https://github.com/hadihans202-debug/webhook-contract-studio/releases/latest/download/Webhook-Contract-Studio.html)

![Webhook Contract Studio showing the sample consent-mapping regression](preview.png)

## Open and run

Download **Webhook-Contract-Studio.html** above and double-click it, or open **index.html** from a local checkout in a modern browser. The application, sample contracts, and synthetic replay are in that one file. It needs no server, package installation, account, or API key.

### Try the nine-delivery replay

1. Scroll to **Comparison results**. The example runs on open. Three of nine deliveries changed.
2. In **Change impact**, select **contact.canMessage · value changed** to compare deliveries 1 and 3. Select **accepted → invalid** to see why delivery 6 now fails the email check.
3. Choose **Load corrected example**. All nine checks should pass, and the impact panel disappears.

Each impact count represents distinct deliveries. A delivery can appear under several changes. **All impacts** clears the impact filter and leaves **Changed only** as set. Reports and saved workspaces always cover the entire replay.

The built-in replay is a small CRM contact-sync change. The proposed version accidentally reverses the do-not-disturb check and requires email for a contact that already passes the current mapping. Studio shows the resulting permission changes and new rejection. It also shows a replay, stale update, invalid timestamp, and conflicting delivery ID. Choose **Load corrected example** to compare the same batch after those two mapping bugs are repaired.

The fixture uses fields from HighLevel’s ContactCreate and ContactUpdate examples. `headers.deliveryId` is a synthetic capture field in Studio’s sample envelope. For your own capture, configure `delivery.id` to point to the actual available delivery identifier. [HighLevel ContactCreate](https://marketplace.gohighlevel.com/docs/webhook/ContactCreate/index.html) · [HighLevel ContactUpdate](https://marketplace.gohighlevel.com/docs/webhook/ContactUpdate/index.html)

## Work with your data

1. Choose **Clear suite** to remove the example pins. Paste or open one JSON object, a JSON array, or a JSONL capture.
2. Edit both contracts in their respective tabs.
3. Run the comparison and use **Changed only** to review differences.
4. Download a diagnostic report or save the full workspace to share a reproduction.

The diagnostic report omits mapped values by default. Enable **Include mapped values in report** only when appropriate. The full workspace always contains the original captures and rule definitions. Review any exported file before sharing.

## Freeze and rerun expectations

The built-in workspace pins all nine expected outcomes. The broken mapping fails three checks. The corrected mapping passes the same suite.

For your own workflow, compare your captures, then choose **Pin all baseline outcomes**, or pin a specific delivery from either result. A status-only check asserts acceptance, rejection, or delivery handling. A status-and-output check also asserts every mapped value. Deliberately pin a value change you want to keep. A sequence digest binds your expectations to the original order and contents of the captures. This avoids tests silently passing against edited or reordered input.

Save the workspace to keep those checks. **Export failing replay** keeps only the prefix through the first failed check because duplicates, stale deliveries, and conflicts can depend on earlier events. The report includes check outcomes and changed paths. Exact expected values remain in the saved workspace.

For CI or terminal use, the same checks run against any saved workspace without a package install:

```sh
node check.mjs --workspace fixtures/demo-workspace.json --repro failure.json
node check.mjs --workspace failure.json --candidate fixtures/fixed.json
node check.mjs --workspace fixtures/demo-workspace.json --candidate fixtures/fixed.json
```

Use separate files for the input workspace, candidate contract, results, and replay. In the displayed impact paths, a literal key such as `a.b` is written as `["a.b"]` so it differs from a nested path.

The checker exits 0 when pinned outcomes pass, 1 for a regression, and 2 when supplied input is invalid. It reports unpinned deliveries separately.

## Contract format

See [baseline.json](fixtures/baseline.json) for the full sample. Field paths use dots, and source paths can index arrays, such as `contacts.0.id`.

| Part | Options |
| --- | --- |
| `input`, `output` | Each field specifies a `type`: `string`, `number`, `integer`, `boolean`, `object`, `array`, or `datetime`. Optional flags are `required`, `nullable`, and a scalar `enum`. Extra fields are allowed. |
| `map` | Each rule has `from` and `to`. An optional `op` applies `copy`, `trim`, `lower`, `integer`, `boolean`, `not`, `phone`, or `utc`. An optional `default` applies only to missing values. |
| `delivery` | Optional. Sets the delivery ID path, aggregate key paths, and UTC event clock path. The replay starts with empty state for each contract. |

Date-time validation requires a UTC ISO timestamp ending in `Z` with optional millisecond precision. Phone normalization expects an international value starting with `+` and declines local numbers that would require guessing a country code. The input is limited to 1,000 deliveries and 2 MB of text.

The engine treats a previously accepted identical delivery as a duplicate and reused IDs with different content as conflicts. It checks older events separately per aggregate. Two deliveries at the same aggregate timestamp are a duplicate if their mapped output matches and a conflict if it differs. A delivery that fails validation does not move the record clock. A raw event that omitted a field remains distinct from one that sent an explicit `null`.

The comparison predicts what the supplied maps would emit. It does not contact a CRM, run a live workflow, or incorporate destination-side effects such as remote triggers and concurrent updates.

## Develop

The standalone `index.html` is included. Use these commands to test the source or rebuild it after editing.

```sh
node --test
node build.mjs
```

There are no project dependencies. The source engine is shared between the standalone browser file and the automated tests.
