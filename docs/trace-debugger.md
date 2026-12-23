# Trace debugger (`?view=trace`)

Reads recorded runs of a two-axis machine and follows them between the drawing, the operation, the sensor values and the instruction, in both directions. One or two logs are shown side by side. It only reads files: there is no connection to a machine, a debugger or an AI model.

**See an example** opens a normal and a stopped run of a virtual pen plotter. The stopped one has lost records, a clock slip of −120 ms and a different calibration and firmware. The disassembly is made up, and the screen says so. `npx tsx scripts/create-trace-demo.ts` writes these files again; `--large 330000 big.jsonl` writes a long log.

## What the screen claims

- **Observed**: the instruction carries a timestamp. **Inferred**: it lies between two timestamps with no record lost, or next to a clock slip. **No time**: only its place in the sequence is known, so it selects nothing in the drawing. Closeness in time is never called a cause, and virtual time says nothing about CPU cycles.
- A listing is used only when its build ID matches the log. With another build the raw PC stays and names disappear, even where the address exists in both. Without symbols, instructions stay and function names don't.
- Logs are told apart by the SHA-256 of the file, so the same operation number or PC in two runs never mixes. Each run keeps its own drawing, calibration, firmware and clocks.
- A log that was stopped, cut off or longer than the limit is partial: its result is unknown, and it can't be saved in a view.

Limits: 400,000 records or 60 million characters per log, 8 logs, 200 instructions per answer, 10 minutes per time range. Only the visible rows are in the page.

## Files

- `astra-trace` (JSON Lines): a header with the SVG, `mmPerUnit`, versions, build ID, clocks, sensors and planned operations; then records `m` (position), `s` (reading), `c` (picture), `i` (instruction, `t` only when it has a timestamp), each with a running number `n`; then `end` with the record count and the result. Missing numbers are gaps.
- `astra-listing` (JSON): build ID, functions, instructions and source lines, for example converted from `llvm-objdump`. There is no converter for Renode or `llvm-objdump` output yet.
- **Save** writes the run manifests, digests, versions, selected ranges and compared listings, not the logs. Opening it asks for the logs with those digests.
- **Report** writes one HTML page without scripts: drawing, numbers, versions, gaps and instructions of the selected stretch. Sources that are named but not in the listing are listed.

`src/trace/trace.ts` holds the reading, queries and selection; `queryTrace` is the place where a document-svg trace index would answer instead.
