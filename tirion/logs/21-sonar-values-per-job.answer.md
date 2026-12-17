All done. Let me provide a summary:

## Summary of Changes

### 1. `src/agents/gate.ts`
- Updated `GateCondition` interface to include `actualValue` and `errorThreshold` fields (replacing `actual` and `expected`)
- Updated `pollQualityGate` to correctly map SonarQube API response fields (`actualValue`, `errorThreshold`) to the `GateCondition` interface

### 2. `src/nurse/chart.ts`
- Added `GateCondition` import
- Added `gateConditions` field to `TreatmentEntry` interface
- Updated `gateLinks` function to also return conditions from gate results
- Updated `buildMorningModel` to include `gateConditions` in treatment entries

### 3. `src/nurse/markdown.ts`
- Added `GateCondition` import
- Added `renderConditionsTable` function to render a markdown table of gate conditions
- Updated `renderTreatmentSection` to include the conditions table for each merged job that has conditions

### 4. `src/nurse/html.ts`
- Added `GateCondition` import
- Added `renderConditionsTableHtml` function to render an HTML table of gate conditions
- Updated `renderTreatments` to include the conditions table
- Added CSS styles for the conditions table

### 5. Tests updated
- `test/agents/gate.test.ts`: Updated `OK_CONDITIONS` fixture to use new field names (`actualValue`, `errorThreshold`)
- `test/nurse/fixtures.ts`: Added gate conditions to J01's gate result in the night JSONL fixture
- `test/nurse/report.test.ts`: Added new test "shows gate conditions table for merged jobs in the treatment log"

### Test Results
- All 432 tests pass
- Coverage: 94.59% statements, 84.19% branches, 96.79% functions, 94.7% lines
- Build succeeds with no TypeScript errors