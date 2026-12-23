# Cost and output error on a drawing (`?view=performance`)

Open an SVG with two or more reports, choose the baseline and the candidate, and select a part. The drawing is coloured by time, by error or by predicted cycles; the table below compares the selected part. The view shows both speed and quality and never picks a winner.

**See an example** opens `public/demos/performance-part.svg` with six made-up reports. Their numbers were invented to show each case and say nothing about a real processor. The header says *Made-up data* while such a report is shown. No benchmark, compiler or LLVM tool runs in the page.

## What is kept apart

- **Method.** Time on hardware, time in a virtual environment and static prediction are labelled and coloured differently, and never compared with each other. A static report that contains times is refused.
- **Conditions.** Input, method, CPU, ISA and error unit have to match before a difference is shown; otherwise the reason is named. Compiler, flags, build, runtime, number type, repetitions and tolerance may differ and are listed. A blank CPU matches nothing.
- **Drawing.** The input digest is the SHA-256 of the SVG file. A report made from another drawing colours nothing.
- **Gaps.** Not measured, not loaded, failed, no value, damaged and unsupported CPU are drawn as a dashed line and counted in the legend. None is drawn as a low value.
- **Typical and worst.** The median and the worst observed time have their own rows, with every sample in the spread.
- **Elements.** A time for a batch is shown as one time for all its elements. A link that was estimated says how. Two units are compared only when they cover the same elements.
- **Error.** A result over its tolerance has a red outline in every colouring, however fast it is.

## Report file

One JSON object per line (`.perf.jsonl`), UTF-8, `\n` line ends. The first line is the header; each later line is one work unit.

- The header has the method, implementation, conditions, input digest, a reference to the raw data with its digest, and `units`: id, kernel, element ids, and where the unit's line is (`offset` in bytes from the end of the header line, `length`, SHA-256 `digest`).
- A unit has every raw time in ns, failures, code size, error, output digest, function, instructions and an optional static analysis with the CPU it was made for. Use `null` for what is not known; a time of 0 is refused.

`writeReport` in `src/performance/performance.ts` writes this layout, and `scripts/generate-performance-demo.ts` shows how to use it. Types are in the same module.

Only the header and the first 64 units of the chosen kernel are read at first. Selecting a part or pressing **Load** reads more, by byte range from a file or a server. Every unit is checked against its digest, and answers are filed by report and unit.

## Save and share

**Save** writes the drawing and the original text of both reports, up to 20 MB each, so raw times and versions come back unchanged; edited conditions are refused and an edited unit is shown as damaged. **Export as HTML** writes one page with the coloured drawing, conditions, raw data references, results and differences.

## Not included

Starting a benchmark job, asking a model for a candidate, and reading `objdump` or `llvm-mca` output directly: a runner has to write the report file.
