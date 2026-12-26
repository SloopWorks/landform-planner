# Transcribing a borehole or soil log

Open **Landscape → Subsurface → Logs & wells**. Locate the actual sampling point, move the probe there, and open **Transcribe a log with AI**. The planner can prepare a transcription request and check a returned draft. It never sends the source document to a server or starts a model.

1. Choose **Download transcription job**. Keep the same study open at the same point. The JSON includes instructions, a response schema and a random job ID. It omits coordinates, study name, imagery, existing observations and personal credentials. A temporary association between the job and the probe stays in this tab.
2. Prepare one redacted log at a time. Keep the borehole ID, date of observation, page number, depth units, depth datum, material names and evidence needed to check the record. Exclude personal details. Provide the document and job to the model separately from the planner. Ask for a single JSON object matching the job schema, saved as `draft.json`. The local example below avoids a hosted model. If using a hosted model, confirm permission to share every page and check the provider's account costs.
3. Choose **Draft JSON** and load the returned file. This step creates a preview only. An error leaves your saved logs alone. **Replace draft** allows a correction using the same job. **Discard draft** clears both the draft and its job. A reload, changed study or discarded job requires a new job.
4. Compare each row with the original, including the source ID, page, observation date, exact position, depth order, unit conversion, material, rock contact and any water measurement. Select each verified interval and confirm the location and evidence. No choices start selected. **Map checked intervals** adds those rows through the normal field-log checks. Unchecked rows are discarded. The probe supplies the location. The job ID checks pairing, but it cannot verify the document, its location, the software that produced the draft or the truth of an excerpt.
5. Accepted rows retain **Reviewed AI draft**, page and evidence alongside their source and date. These may identify the location. Protect device storage, field log exports and offline copies accordingly. Use the log's **Remove** action to withdraw a row. An accepted contact can participate in a modeled surface. Never approve a guessed contact.

## Local Codex example

Use a trusted machine with a current [Codex CLI](https://developers.openai.com/codex/cli/reference/) and a compatible, already downloaded local vision model in Ollama. Check `codex exec --help` for support. Keep sensitive records offline with a local-only provider. Use a clean, isolated working folder containing only the job and the redacted image. The command in the panel uses the actual job filename. The shell example below assumes you renamed that file to `job.json` and your image to `page.png`. Substitute the name of your installed local model for `LOCAL_MODEL`.

```sh
codex exec --oss --local-provider ollama --model LOCAL_MODEL \
  --ephemeral --ignore-user-config --skip-git-repo-check --sandbox read-only \
  --disable shell_tool --disable unified_exec --disable plugins --disable hooks --disable apps \
  -c 'web_search="disabled"' --image page.png --output-last-message draft.json - < job.json
```

[Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/) reads the supplied instructions from standard input and saves the final message. The image must contain legible information, including units and a depth reference. Ensure the correct original page number is visible. For multipage documents, use a local tool that preserves original page references. Verify that the model supports images and JSON and the endpoint stays local. A CLI running on your computer can still contact a hosted model under other configurations. The browser job has no credential, execution or billing mechanism.

## Draft format

The downloaded job contains the full JSON Schema. The example below uses fictional data and a placeholder job ID. It must never be used as a field observation.

```json
{
  "version": 1,
  "kind": "landform-field-draft",
  "jobId": "COPY_THE_ID_FROM_THIS_JOB_ONLY",
  "source": "Example boring 1",
  "observed": "2024-05-07",
  "unit": "ft",
  "intervals": [
    {
      "from": 0,
      "to": 1.5,
      "material": "Sandy loam",
      "page": 1,
      "evidence": "0–1.5 ft Sandy loam",
      "water": null,
      "contact": null
    }
  ],
  "omissions": "Next interval unreadable"
}
```

- Each draft covers a single source and observation date with one unit. Use decimal depths below ground in cm, m, ft or in. The planner converts to centimeters locally. Ground elevations, mixed units, assumed thicknesses, interpolated layers and unbounded intervals require separate review. Keep gaps. Survey ranges and predictions do not belong in the log.
- The planner checks the response structure, current job and probe, file size up to 64 KiB, up to 40 sorted non-overlapping intervals at depths from 0 to 100 m, and single-line evidence of up to 180 characters. Each excerpt must include the two decimal depth numbers and material phrase. These basic consistency checks cannot detect every transcription or interpretation error.
- For a rock contact, use `hard` or `weathered` only if the top of the material explicitly records the corresponding rock or bedrock. Leave ambiguous entries null. The automatic contact and water checks recognize conservative English terms only. Check the original wording manually for other languages. A water value requires an explicit depth below ground in the same unit and excerpt. Drilling depth and first water strike do not establish water level.
- Missing information never triggers automatic filling. Empty drafts, out-of-bounds records and unsupported shapes produce a message without mapped intervals. A conflicting overlap for the same source, date and point rejects the selected batch. Exact duplicates cannot add another copy. Unaccepted drafts are absent from logs, profile exports and offline study data.

Run `node --test tests/subsurface-transcript.test.mjs` for the local contract and approval checks. The tests use synthetic reports and do not send records to an AI service.
