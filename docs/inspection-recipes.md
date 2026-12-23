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

Unresolved steps add no annotation. If a required text is missing, nothing can be applied. A failed condition is added as *Review*.

Applying again replaces the step's own annotation. Annotations a person edited or confirmed are left as they are, and an AI run keeps annotations written by steps.

**Export** writes the recipe to a file and **Import** reads one. Nothing is kept in the browser: steps stay in the open tab, across documents, until you reload it. Exporting a changed recipe raises its version by one, counted from the file it came from. Keep earlier files if you need earlier versions.

## Limits

- Pages without text in the preview can't be checked: scans, images, and PDFs opened in the browser-only version, which draws PDF pages as pictures.
- One value per step. Tables with repeated rows need a label that appears once.
- Steps are proposed by rules, not by a model. Corrections and "remaining pages" rules made in a run never become steps on their own.

`src/recipeChecks.ts` holds the logic and `src/recipeChecks.test.ts` the counter-examples (missing item, repeated heading, other unit, other form, older specification).
