# Partial edit

Open the app with `?view=partial-edit` to change a few parts of an SVG and see that nothing else changed. It also works on GitHub Pages.

1. Open an SVG and click the parts to change. Arrow keys step through them; *Enclosing group* takes the group around the last one.
2. Change colour, text or position, remove the parts, or ask a model. An SVG edited in another program can be compared as well.
3. Look at before and after with the list of differences, then approve or reject.

The opened file is never written. Approved changes are saved as a new file, and *Undo* goes back one approval.

## What is checked

A patch lists changes by element ID (`fill`, `stroke`, `text`, `move`, `remove`) and the SHA-256 of the drawing it was made for.

- A patch for another version is refused as a whole.
- A change to a part that was not chosen, or that doesn't exist, is refused and listed.
- The result is then compared with the drawing before it: every element and attribute, including gradients and drawing order, and the pixels outside the chosen parts. This does not rely on the patch, so it holds for a file edited elsewhere too.
- Differences outside the chosen parts are marked *Outside*. Approving needs an extra tick.
- New overlaps and parts that leave the page are listed. Those that were there before are not.

A model receives a picture of the whole drawing, the kind and place of the chosen parts, and your goal. It gets no text from the drawing as an instruction, though it can read text in the picture.

## Measured

`npm run measure:workspace` changes or removes one element at a time on the pages of two synthetic documents:

| Document | Measured | Result |
| --- | --- | --- |
| product-hunt-termination-contract.pdf | One element outside the choice changed: flagged | 264 / 264 |
| product-hunt-termination-contract.pdf | Only the chosen element changed: flagged | 0 / 264 |
| product-hunt-termination-contract.pdf | Patch for an element that was not chosen: refused, drawing unchanged | 264 / 264 |
| customer-feedback-demo.xlsx | One element outside the choice changed: flagged | 24 / 24 |
| customer-feedback-demo.xlsx | Only the chosen element changed: flagged | 0 / 24 |
| customer-feedback-demo.xlsx | Patch for an element that was not chosen: refused, drawing unchanged | 24 / 24 |

In `npm run test:workspace-e2e`, a file where a pipe had also been moved could not be approved without the extra tick, and a recorded model answer that tried to colour an unchosen tank had that change refused. No live model was tried, so nothing is claimed about the quality of its proposals.

## Limits

- The saved SVG has its styles written on each element. Scripts, animation and external files are removed on opening, and the screen lists them.
- Parts without an ID get one by position. If another program adds parts before them, more differences are shown than were made.
- Changing text puts it on one line.
- Pixels are compared in this browser, with its fonts. Differences of a shade or two, as from smoothing, are ignored.
