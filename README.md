# 23JE0528 · Madhav Abhimanyu Kulkarni

**PEP Brands FDE Technical Assignment — Purchase Order Desk**

[Live app](https://pep-purchase-order-desk.oakenmaple4.chatgpt.site) · [Health check](https://pep-purchase-order-desk.oakenmaple4.chatgpt.site/health)

| Username | Role |
| --- | --- |
| creator1 | Creator |
| creator2 | Creator |
| approver1 | Approver |
| lead1 | Creator and Approver |

Live demo passwords are shared with the submission. For local development, setup generates four disposable passwords in the ignored `.dev.vars.logins` file. Runtime secrets are listed in `.env.example`. Set a fresh `SESSION_GENERATION` value when rotating passwords to invalidate existing cookies.

## What works

Creators upload one PDF (up to 5 MB), review and correct the extracted draft, and submit it. Finance opens the queue and approves or rejects with a reason. A rejected order returns to its creator for edits and resubmission on the same record. Every upload, saved edit, and status transition has actor and server timestamp in the action history. Approved orders are final.

Part 1 **L1 and L2** read digital PDF headers, printed totals and line items. The server accepts the specified INR formats and date variants. It stores dates in ISO format and displays them as DD-MM-YYYY. Prices and totals use integer paise. Quantities support up to three decimal places. The line and PO comparisons use a ₹1 tolerance. Header-only orders display “Line items not checked.”

| Test file | Expected result |
| --- | --- |
| `sample_1_digital.pdf` | Five lines, including the wrapped description, and ₹2,54,200 calculated |
| `sample_2_mismatch.pdf` | ₹1,42,500 printed versus ₹1,24,500 calculated. Submit is blocked until corrected. |
| `sample_3_resent.pdf` | Duplicate of PO-2026-001. Upload is blocked once Sample 1 exists. |
| `sample_4_garbled.pdf` | Manual draft with a clear message and blank fields |

## Run locally

Requires Node.js 22 or later and npm. From a fresh checkout:

```sh
npm ci
npm run setup
npm run dev
```

Open the localhost URL printed by Wrangler. Read `.dev.vars.logins` for the local accounts. Wrangler emulates D1 and R2 and keeps its local state in the ignored `.wrangler/` directory. The live app uses hosted Cloudflare D1 and private R2 bindings through Codex Sites.

Run `npm test` for the validation, synthetic PDF and workflow tests. To include the four supplied files, set `PDF_SAMPLE_DIR` to the directory that contains them. The suite also generates a digital PDF with a different date format, supplier label, currency and wrapped description.

## Architecture and upload journey

```text
Browser ── HTTPS + session cookie ── Worker API
                                        ├── PDF.js text extraction + validation
                                        ├── R2 private bucket (original PDFs)
                                        └── D1 (orders, sessions, action history)
```

1. The browser posts the chosen PDF to `/api/orders`. The Worker checks the session, Creator role, size and PDF type.
2. The Worker reads text and positions through PDF.js (via `unpdf`). It normalizes the extracted fields and returns manual entry when the text quality and known field labels give insufficient evidence of usable data.
3. The Worker writes the original bytes to R2 under a generated object key. It inserts the normalized draft in D1. A database uniqueness constraint rejects a reused PO number across users and statuses. A trigger records the upload. If the insert fails on a duplicate, the Worker removes that upload's unreferenced object.
4. The response contains the editable draft and field-level checks. Submit reruns every check with the submitted data. Open original PDF calls the same authorized API and streams from private R2.

## Authorization and diagnostics

- [`worker/auth.js`](worker/auth.js) verifies bcrypt credentials and keeps expiring session token hashes in D1. The browser receives an HttpOnly cookie. An absent or invalid session returns **401**.
- [`worker/orders.js`](worker/orders.js) checks roles, ownership and state for every operation, including original PDFs. Wrong-role and self-decision requests return **403**. Out-of-scope reads and creator edits return **404** to avoid revealing that another creator's PO exists.
- A conditional write checks both status and version. Stale edits and decisions return **409**. [Database triggers](drizzle/0001_purchase_orders.sql) append history in the same write and prevent changing or deleting history entries.
- For a failing approval, check `/health` for D1 reachability, then capture the response code and request ID from the failing request. A **401** points to the session, **403** to role or self-approval, and **409** to a stale or already-decided PO. Search the Worker logs by request ID for server failures and check the active deployment, schema, and environment configuration. Refresh the queue before retrying a stale decision.

## Decisions and limitations

The implementation uses a Cloudflare Worker with plain JavaScript, CSS, esbuild, bcryptjs, and PDF.js via unpdf. It uses no UI or application starter template. The four demo users are fixed fixtures. For a team rollout, add account administration, stronger sign-in rate limits, and storage reconciliation for uploads with an uncertain database response.

The parser handles the supplied digital layout and a small set of label and table variants. It reads the first 20 pages and warns about partial extraction. When a table continues without repeated headings, it reuses the preceding page’s table layout. Layouts without recognizable headings, individual rows split across pages, and tax or discount breakdowns beyond the printed total need manual review. OCR was skipped. To add it, render pages with insufficient text or semantic signals, run OCR with word coordinates and confidence scores, and pass the result through the same parser and server checks. Low-confidence numerals need review against the original.

AI assistance was used in one Codex conversation. See [AI session](ai-session/README.md) for the export location.
