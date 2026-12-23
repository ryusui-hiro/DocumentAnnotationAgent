# Inspection recipes and check steps

A recipe is a JSON file (`*.recipe.json`) with an instruction, label rules and, from version 1, **check steps**. Steps are deterministic: they read the text of the page preview and never call a model.

1. Annotate the values in one document, then open **Check steps** next to *Annotations* and choose **Add from confirmed annotations**. Each step stores the printed text next to the value (`Shaft length`), where the value sits, its type and its unit. The value and its position are not stored.
2. Add conditions: a limit, a range, or the value of another step. Compatible units are converted (12.1 cm against 121 mm).
3. In **Text every matching document contains**, list the form title and, if it matters, the specification revision.
4. Open another document of the same form. **This document** shows what each step finds there. Nothing is written until you choose **Add annotations**.

| Result | Meaning |
|---|---|
| Not found / appears more than once | No label, or several. A step never picks one of several matches. |
| Value is unclear | A range, a decimal comma, extra words, or a date such as 03/04/2026. |
| Different unit | The unit is missing, or measures something else. |
| Nothing to compare with | The step it refers to found no value. |

**If missing** decides what an absent value means: *Report* shows it as not found, *Skip* leaves the step out.

Unresolved steps add no annotation. If a required text is missing, nothing can be applied. A failed condition is added as *Review*.

Applying again replaces the step's own annotation. Annotations a person edited or confirmed are left as they are, and an AI run keeps annotations written by steps.

**Export** writes the recipe to a file and **Import** reads one. Nothing is kept in the browser: steps stay in the open tab, across documents, until you reload it. Exporting a changed recipe raises its version by one, counted from the file it came from. Keep earlier files if you need earlier versions.

**Include an example from this document** is off by default. When on, the exported file also holds the document's hash, each step's result with the printed value, and up to five model answers from this dialog with the annotation text they were based on. An example is checked on import, never used for matching, and never passed on to the next export by itself. Files without one still open.

## Suggestions from a model

**Suggest with AI** asks the connected provider for steps, including conditions written in your labels and notes (`Must be 121 mm or less`) and comparisons between two annotations. Add or dismiss each suggestion. Nothing is added or applied by itself, and stopping, an error or closing the dialog leaves your steps as they were.

- Sent: up to 50 confirmed annotations (label, note, text, and whether you corrected a model's result) and the text printed inside, left of and above each one. The rest of the document is not sent. The text is passed as data, separate from the instructions.
- Each suggestion belongs to one annotation and must find that same value in the open document. Others are dropped, so one correction can't become a rule about another item.
- A limit that isn't in your label or note is removed from the suggestion. Whether it is an upper or a lower limit is the model's reading: check it before adding.

Every request has its own id, and step ids are made from it. Reading a saved answer again (`groundProposals`) gives the same steps, ids and results without a model; asking again makes new ones. The app has no button for replaying a file.

`src/stepProposals.ts` holds the prompt, the schema and these checks. The server route is `POST /api/ai/step-proposals`; the browser-only version calls the provider directly.

## Measurement

**These are synthetic forms, not real ones.** They show where the step engine stops and where it goes wrong, not how well it works on your documents. No model is involved; the quality of suggestions has not been measured.

Measured 2026-12-23 on an Apple silicon Mac, seed 4401:

| Forms | Count | Completed | Wrong target | Wrong verdict | Steps to fix per form | Refused | Median time |
|---|---|---|---|---|---|---|---|
| Used to build the recipe | 1 | 100.0% | 0.0% (0/8) | 0 | 0.00 | 0/1 | 0.17 ms |
| Same layout, new values | 40 | 100.0% | 0.0% (0/320) | 0 | 0.00 | 0/40 | 0.06 ms |
| Moved: other order and margins | 40 | 100.0% | 0.0% (0/320) | 0 | 0.00 | 0/40 | 0.05 ms |
| Moved: values under the labels | 40 | 0.0% | – (0/0) | 0 | 8.00 | 40/40 | 0.07 ms |
| Changed wording (2 labels) | 40 | 71.6% | 0.0% (0/229) | 0 | 2.27 | 0/40 | 0.05 ms |
| Missing item (1–2) | 40 | 98.1% | 0.0% (0/256) | 0 | 0.13 | 0/40 | 0.04 ms |
| Repeated heading (1 label) | 40 | 85.3% | 0.0% (0/273) | 0 | 1.18 | 0/40 | 0.06 ms |
| Other unit: cm for mm | 40 | 100.0% | 0.0% (0/320) | 0 | 0.00 | 0/40 | 0.05 ms |
| Other unit: kgf·cm for N·m | 40 | 87.5% | 0.0% (0/280) | 0 | 1.00 | 0/40 | 0.05 ms |
| Other form | 40 | – | – (0/0) | 0 | – | 40/40 | 0.05 ms |
| Old specification | 40 | – | – (0/0) | 0 | – | 40/40 | 0.05 ms |

- One form builds the recipe (8 steps, 6 conditions, title and specification required). All other forms are held out.
- *Completed*: values printed in the form that were found in the right place with the right verdict. *Wrong target*: annotations on something other than the item's value, out of all annotations written. *Steps to fix*: per form, printed values without a correct result, plus annotations for items that aren't there. *Refused*: nothing could be applied.
- Time covers finding, comparing and planning annotations for one page, not reading the page or a person's work.
- **The engine was changed once after seeing a held-out group.** In the first run (seed 44), forms with values under the labels got a wrong target in 40 of 40 annotations: a text step set to *Right* took the next item's label as its value. A neighbouring text that is another step's label, or ends with a colon, is now refused. After that change, seed 44 and the fresh seed 4401 both give 0 wrong targets. The fresh seed makes new values and orders from the same kinds of forms, so it isn't independent evidence for other layouts.
- What can still go wrong: a neighbouring label without a colon that **no step uses** looks like any other text, so a text step can take it as its value. Check text steps in the preview when a layout differs.
- Forms with values under the labels are refused, not read: a person has to change *Right* to *Below* in every step.

Run it again with `npm run measure:recipes -- 4401` (the default seed is 44). For one seed, only the date and time columns change.

## Limits

- Pages without text in the preview can't be checked: scans, images, and PDFs opened in the browser-only version, which draws PDF pages as pictures.
- The browser-only version reflows Office files: worksheet values are labeled by cell (`B2: 1234`), and the suggested required text is the file name. Replace it with the form title.
- One value per step. Tables with repeated rows need a label that appears once.
- **Add from confirmed annotations** uses rules, not a model. Corrections and "remaining pages" rules made in a run never become steps on their own.

`src/recipeChecks.ts` holds the logic and `src/recipeChecks.test.ts` the counter-examples (missing item, repeated heading, other unit, other form, older specification). `src/stepProposals.test.ts` and `scripts/step-proposals-api.test.mjs` cover suggestions with fake models.
