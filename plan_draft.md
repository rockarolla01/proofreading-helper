# EPUB Proofreading Workbench — Project Plan for Claude Code

## 1. Project Overview

Build a Windows desktop application for proofreading an EPUB against its original scanned PDF.

The application is intended for books that have been digitized using OCR. The user manually compares the original scanned pages with the extracted EPUB text, corrects OCR errors, and verifies that the EPUB's existing formatting is preserved.

The application must provide three synchronized but independently usable work areas:

1. **PDF Viewer** — displays the original scanned PDF.
2. **EPUB Visual Editor** — displays and edits the EPUB text.
3. **HTML Source Editor** — displays and edits the underlying XHTML source of the currently selected EPUB document.

The three areas must be arranged vertically, with draggable horizontal splitters allowing the user to adjust their heights.

The application is primarily a manual proofreading tool. It is not intended to perform OCR, automatically align PDF and EPUB content, or act as a general-purpose EPUB editor.

## 2. Initial Technology Assessment

**Do not assume a technology stack in advance.**

Before implementing the application:

1. Evaluate suitable technologies and frameworks for a Windows desktop application.
2. Consider the requirements below, especially:
   - Reliable PDF rendering and navigation.
   - Editing XHTML while preserving existing markup.
   - Bidirectional synchronization between visual and source editors.
   - Direct access to files in an extracted EPUB directory.
   - Local persistent storage.
   - Offline operation.
   - Maintainability and ease of future development.
3. Propose a concrete technology stack and explain the reasons for choosing it.
4. Identify significant technical risks and suggest ways to mitigate them.
5. Present the proposed architecture and implementation plan before starting substantial implementation.

Prefer mature, actively maintained libraries. Avoid unnecessary complexity and dependencies.

The application must work fully offline. No cloud services or external APIs should be required.

## 3. Project Model and File Structure

A proofreading project consists of two user-selected resources:

- The original PDF file.
- A directory containing the extracted contents of an EPUB.

The application must work directly with the extracted EPUB directory.

It does not need to open or extract EPUB ZIP archives, and it must not rebuild or export an EPUB archive.

A typical extracted EPUB directory contains:

- `META-INF/container.xml`
- An OPF package document.
- XHTML content documents.
- CSS stylesheets.
- Images and other EPUB resources.
- Navigation documents and other metadata.

The application must parse `container.xml` and the OPF package document to determine the EPUB structure, manifest, and spine reading order.

The original PDF must never be modified.

Only the XHTML files explicitly edited by the user should be modified. Other EPUB resources must remain untouched.

A project should store at least:

- Project ID and name.
- Original PDF file path.
- Extracted EPUB directory path.
- Last opened XHTML document.
- Last known proofreading position.
- View settings.
- Bookmarks.
- Other application-specific state.

The application should support reopening an existing project and restoring the previous session.

## 4. Main Window Layout

The main window must contain three vertically stacked, independently resizable sections.

### 4.1. PDF Viewer

The top section displays the original PDF.

Required functionality:

- Open and render the PDF.
- Navigate between pages.
- Go to a specific page.
- Zoom in and out.
- Fit page to viewport.
- Fit page width to viewport.
- Display the current zoom level.
- Pan the page using mouse dragging.
- Support convenient mouse-wheel navigation and zooming, with an appropriate modifier key.
- Preserve the current page and viewport position when resizing the PDF section.

PDF zoom must be independent of EPUB text zoom.

The height of the PDF section must be adjustable using the splitter between the PDF viewer and the EPUB editor.

This is particularly important for proofreading. The user must be able to make the PDF viewport tall enough to see:

- A single original line.
- Several consecutive lines.
- A complete paragraph.
- A line together with the preceding and following lines.

This flexibility is necessary when checking words split across original printed lines, hyphenation, and paragraph context.

Changing the PDF viewport height must not unexpectedly reset the current page, zoom level, or scroll position.

When changing zoom, preserve the approximate position of the visible content whenever possible.

### 4.2. EPUB Visual Editor

The middle section displays the EPUB text in a readable, editable form.

The user must be able to navigate through the EPUB according to its spine reading order and edit the text directly.

The editor must support two display modes.

**Single-Line Mode**

- Display each paragraph as one continuous horizontal line.
- Disable automatic line wrapping.
- Allow horizontal scrolling.
- This mode is useful for comparing individual lines and inspecting long paragraphs without changing their layout.

**Multi-Line Mode**

- Allow paragraphs to wrap naturally across multiple visual lines.
- Use the available editor width.
- Allow vertical scrolling.
- The user must be able to see several lines or an entire paragraph at once.

The user must be able to switch between these modes at any time.

Additional requirements:

- Adjust the EPUB text display scale or font size.
- Keep EPUB display scaling independent of PDF zoom.
- Allow the user to resize the EPUB editor section.
- Preserve the current editing position and cursor position when changing display scale or layout mode, whenever possible.
- Support horizontal scrolling in Single-Line Mode and vertical scrolling in Multi-Line Mode.
- Provide convenient navigation between paragraphs and XHTML documents.
- Clearly indicate the currently selected document and paragraph.

The EPUB display scale is a presentation setting only. It must not modify the EPUB's actual CSS, font declarations, or other source formatting.

The application should avoid unnecessary visual styling. The primary objective is accurate and comfortable proofreading.

### 4.3. HTML Source Editor

The bottom section displays the complete XHTML source of the currently selected EPUB content document.

It must provide:

- Syntax highlighting.
- Line numbers.
- Text editing.
- Basic code editor navigation and search.
- Clear indication of XML/XHTML parsing or validation errors.

The source editor must display the actual source document, not a reconstructed approximation of it.

The user must be able to edit the XHTML directly.

The source editor is intended primarily for inspecting and correcting markup, including verifying that formatting tags are preserved correctly after visual editing.

For example, the user should be able to verify that editing a paragraph did not introduce unwanted empty tags such as `<i></i>` or `<b></b>`.

## 5. EPUB Editing and Markup Preservation

This is one of the most important parts of the application.

The application must preserve the existing XHTML structure and formatting as much as possible.

### 5.1. Canonical Source of Truth

The XHTML document is the canonical source of truth.

The visual editor and source editor are two different representations of the same underlying document.

Changes made in either editor must eventually be reflected in the other.

The application must not silently discard changes made in either editor.

### 5.2. Visual Editing

The visual editor should support basic text editing and preserve existing inline formatting.

At minimum, support:

- Bold.
- Italic.

Recognize common XHTML formatting elements such as:

- `<b>` and `<strong>`.
- `<i>` and `<em>`.

Existing formatting must be retained when editing text inside or around formatted sections.

For example, given:

`<p>Some <i>important</i> words.</p>`

If the user changes `important` to `very important`, the result should be:

`<p>Some <i>very important</i> words.</p>`

The application must not unnecessarily reconstruct or normalize the entire document when only a small part has changed.

Avoid generating empty formatting elements such as:

- `<i></i>`
- `<b></b>`
- `<strong></strong>`
- `<em></em>`

Existing XHTML elements and attributes that are not directly supported by the visual editor must not be silently removed.

This includes, for example:

- Hyperlinks and anchors.
- Footnote references.
- IDs and classes.
- Other inline elements.
- Existing attributes.
- Special entities and characters.

The application does not need to provide hyperlink editing functionality. However, existing hyperlink markup must remain intact when the user edits nearby text.

### 5.3. Source Editing

The user must be able to edit the complete XHTML source directly.

After a successful source edit:

1. Validate the document as well-formed XML/XHTML.
2. Parse the updated document.
3. Refresh the visual editor.
4. Update the document model.
5. Preserve the user's current position as much as possible.

If the source contains invalid XML/XHTML:

- Display validation errors.
- Preserve the user's source edits.
- Do not replace the last valid document model with an invalid one.
- Do not silently discard or overwrite the invalid source draft.
- Allow the user to correct the source.

### 5.4. Bidirectional Synchronization

The application must handle synchronization between the visual editor and source editor carefully.

Important cases to handle:

- Text insertion and deletion.
- Editing text inside bold or italic formatting.
- Editing text adjacent to formatted spans.
- Nested formatting.
- Multiple adjacent formatting elements.
- Paragraph boundaries.
- Special characters and XML entities.
- Footnote references.
- Existing hyperlinks and anchors.
- Empty formatting elements.
- Whitespace and line breaks.

Avoid unnecessary full-document serialization after every visual edit.

Prefer targeted updates to the relevant XHTML nodes or ranges so that unrelated markup, attributes, whitespace, and document structure remain unchanged.

The source editor must show the actual updated XHTML after visual changes.

The visual editor must reflect valid changes made in the source editor.

If both editors contain unsaved changes that conflict, the application must detect the conflict and ask the user to resolve it rather than silently overwriting one version.

### 5.5. Markup Preservation Tests

Create dedicated automated tests for the XHTML editing and synchronization layer.

At minimum, test the following cases:

1. Editing plain text in a paragraph.
2. Replacing text inside an italic element.
3. Replacing text inside a bold element.
4. Inserting text next to an existing formatted span.
5. Deleting all text inside a formatting element.
6. Nested bold and italic elements.
7. Adjacent formatting elements.
8. Special XML characters and entities.
9. Existing hyperlinks and anchors.
10. Footnote references.
11. Paragraph boundaries.
12. Existing attributes and IDs.
13. Invalid XHTML source drafts.
14. Synchronization after multiple consecutive edits.
15. Opening and saving an unchanged document without unnecessary markup changes.

Use representative XHTML fixtures based on real EPUB structures.

The tests must verify not only the rendered text but also the resulting XHTML markup.

## 6. Navigation and Proofreading Workflow

The application should make it easy to move through a book while comparing the PDF and EPUB.

Required functionality:

- Navigate through EPUB content documents in spine order.
- Navigate between paragraphs.
- Display the current document and paragraph position.
- Move to the previous or next paragraph.
- Move to the previous or next XHTML document.
- Navigate directly to a selected EPUB document.
- Keep the PDF and EPUB positions independent.

Do not attempt automatic PDF-to-EPUB text alignment.

The user is responsible for finding the corresponding location in the PDF.

The application should nevertheless make it convenient to adjust both viewports independently while proofreading.

## 7. Bookmarks

Allow the user to create bookmarks for important proofreading positions.

A bookmark should preserve both PDF and EPUB positions.

Store:

- Bookmark title.
- Optional description.
- PDF page number.
- PDF zoom level.
- PDF viewport position.
- Current EPUB XHTML document.
- EPUB paragraph or text position.
- EPUB scroll position.
- EPUB display scale.
- EPUB layout mode.

The user should be able to:

- Create a bookmark.
- Edit its title and description.
- Delete a bookmark.
- Navigate to a bookmark.
- See a list of saved bookmarks.

When navigating to a bookmark, restore both viewports as closely as possible to their saved positions.

## 8. Application State and Persistence

The application must persist its state locally.

Use a suitable local database or another robust storage mechanism, based on the technology assessment.

Persist at least:

**Project state**
- Project metadata.
- PDF path.
- EPUB directory path.

**PDF view state**
- Current page.
- Zoom level.
- Viewport position.
- PDF section height.

**EPUB view state**
- Current XHTML document.
- Current paragraph or text position.
- Scroll position.
- Display scale.
- Single-Line or Multi-Line mode.
- EPUB section height.

**Application state**
- Splitter positions.
- Last opened project.
- Window dimensions and position.
- Bookmarks.

Restore the previous session when the application starts.

All state must be stored locally. No cloud synchronization is required.

## 9. Saving and Recovery

The application must save modified XHTML files reliably.

Requirements:

- Autosave after a short debounce period following editing.
- Save when navigating away from a modified document.
- Save before closing the application.
- Display clear save status, such as Saving, Saved, or Error.
- Avoid unnecessary writes when the document has not changed.
- Use safe file-writing techniques, preferably temporary files followed by atomic replacement where supported.
- Never overwrite the original PDF.
- Never modify unrelated EPUB files.

Implement a backup or recovery mechanism.

At minimum:

- Create a backup of an XHTML file before its first modification by the application.
- Preserve enough information to recover from an interrupted or failed save.
- Consider an undo/redo mechanism for editing operations.
- Do not silently lose unsaved changes if the application crashes or closes unexpectedly.

## 10. User Interface and Usability

The UI should be practical and unobtrusive.

Priorities:

1. Comfortable proofreading.
2. Accurate text editing.
3. Reliable markup preservation.
4. Fast navigation.
5. Clear feedback about saving and validation.

Avoid unnecessary features and complicated menus.

The main window should provide convenient controls for:

- Opening or creating a project.
- Navigating PDF pages.
- Adjusting PDF zoom.
- Adjusting EPUB display scale.
- Switching EPUB layout modes.
- Navigating EPUB paragraphs and documents.
- Creating and navigating bookmarks.
- Saving and viewing save status.

The three main sections must be resizable independently through splitters.

The application should remember the user's preferred layout.

## 11. Architecture and Code Quality

Design the application with clear separation of responsibilities.

Separate at least the following logical areas:

- Desktop application shell and window management.
- Project management.
- PDF rendering and navigation.
- EPUB package and spine parsing.
- XHTML document model.
- Visual editing.
- Source code editing.
- Editor synchronization.
- Persistence and bookmarks.
- File operations and recovery.

The XHTML editing and synchronization logic should be isolated from the UI so it can be tested independently.

Use TypeScript types or equivalent strong typing where appropriate.

Avoid putting complex document manipulation logic directly into UI components.

Prefer small, maintainable modules with clear interfaces.

## 12. Testing

Implement automated tests throughout development.

Important areas:

- EPUB container and OPF parsing.
- Spine and document navigation.
- XHTML parsing and validation.
- XHTML markup preservation.
- Visual/source editor synchronization.
- Persistence and session restoration.
- Bookmark restoration.
- Safe file saving and recovery.
- PDF navigation and view state.
- Viewport resizing and independent zoom.
- Single-Line and Multi-Line EPUB modes.

Add integration tests for the main proofreading workflow.

Manually verify the application with a representative extracted EPUB containing:

- Multiple XHTML documents.
- Paragraphs with bold and italic formatting.
- Footnotes.
- Hyperlinks.
- Anchors and IDs.
- Special characters.
- Long paragraphs.
- Various XHTML structures.

## 13. Non-Functional Requirements

- Windows 10 and Windows 11 support.
- Fully offline operation.
- No cloud services or external APIs.
- Reasonable memory usage.
- Responsive UI when working with large books.
- Reliable handling of long XHTML documents.
- No accidental modification of unrelated files.
- Maintainable architecture.
- Clear error handling and logging.

## 14. Explicitly Out of Scope

Do not implement the following unless explicitly requested later:

- OCR.
- Automatic PDF-to-EPUB text alignment.
- AI proofreading or grammar correction.
- Automatic correction of OCR errors.
- EPUB ZIP extraction.
- EPUB ZIP rebuilding or export.
- General-purpose EPUB authoring.
- Editing images or other EPUB resources.
- Hyperlink editing as a dedicated feature.
- Advanced typography and layout editing.
- Cloud storage or collaboration.
- Online services or external APIs.

## 15. Implementation Strategy

Work incrementally. Do not attempt to implement the entire application in one step.

Before coding, complete the technology assessment and propose the architecture.

Then implement in the following phases.

### Phase 1 — Project Foundation

- Set up the application and development environment.
- Implement the main window.
- Implement the three vertically stacked resizable sections.
- Implement project creation and opening.
- Implement local project state persistence.
- Verify that the application runs on Windows.

Deliverable: a working desktop application with the basic layout and project model.

### Phase 2 — PDF Viewer

- Implement PDF loading and rendering.
- Add page navigation.
- Add zoom and fit controls.
- Add mouse panning.
- Implement independent PDF viewport resizing.
- Persist and restore PDF view state.

Deliverable: a usable PDF viewer integrated into the main window.

### Phase 3 — EPUB Parsing and Navigation

- Read the extracted EPUB directory.
- Parse `container.xml`.
- Parse the OPF package document.
- Resolve manifest and spine entries.
- Load XHTML documents.
- Extract paragraphs and provide navigation in spine order.

Deliverable: the application can display the EPUB's text in the correct reading order.

### Phase 4 — EPUB Visual Editor

- Implement text editing.
- Support bold and italic formatting.
- Preserve unsupported existing markup.
- Add Single-Line and Multi-Line modes.
- Add independent text display scaling.
- Implement EPUB viewport resizing.
- Preserve cursor and scroll position when changing display settings.

Deliverable: a usable visual proofreading editor.

### Phase 5 — XHTML Source Editor

- Implement a source code editor with syntax highlighting.
- Display the complete XHTML document.
- Support direct source editing.
- Add XML/XHTML validation.
- Preserve invalid source drafts.

Deliverable: a functional source editor.

### Phase 6 — Bidirectional Synchronization

- Implement synchronization between visual and source editors.
- Preserve existing XHTML markup.
- Use targeted document updates where possible.
- Handle conflicting unsaved changes.
- Add comprehensive markup preservation tests.

Deliverable: reliable editing in either representation without unintended markup changes.

This phase is particularly important. Do not consider the application complete until the synchronization and markup preservation tests pass.

### Phase 7 — Saving, Bookmarks, and Recovery

- Implement autosave.
- Add safe file writes.
- Add backup and recovery.
- Implement bookmarks.
- Restore the previous session.

Deliverable: reliable persistent proofreading projects.

### Phase 8 — Polish and Verification

- Improve keyboard navigation and usability.
- Add clear error handling and save status.
- Test with a large, realistic EPUB.
- Test all viewport and zoom settings.
- Verify that unrelated EPUB files remain untouched.
- Verify that the original PDF is never modified.
- Fix performance and stability issues.

Deliverable: a stable application ready for regular use.

## 16. Instructions for Claude Code

Follow these instructions throughout the project:

1. Start by analyzing the requirements and proposing a technology stack. Do not start substantial implementation before presenting the assessment.
2. Identify the most difficult technical risks, especially XHTML markup preservation and synchronization between the two editors.
3. Prefer a working, maintainable solution over an unnecessarily sophisticated architecture.
4. Implement the application incrementally, following the phases above.
5. Keep the application runnable after each phase.
6. Write automated tests for important document manipulation logic.
7. Do not silently discard unsupported XHTML elements or attributes.
8. Do not normalize or rewrite entire XHTML documents unnecessarily.
9. Do not modify the original PDF or unrelated EPUB resources.
10. Do not introduce features listed as out of scope.
11. Document important architectural decisions and assumptions.
12. If a requirement is ambiguous or a technical limitation is discovered, explain the issue and propose alternatives before making a significant design compromise.

The primary success criterion is a reliable, comfortable proofreading workflow in which the user can compare the original PDF with the EPUB text, correct OCR mistakes, and inspect the actual XHTML source without losing existing formatting or document structure.