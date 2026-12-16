# Annotator

Annotator is a local Windows PDF editor. Double-click **Launch-Annotator.cmd** or create a Windows desktop shortcut that points to it. The launcher opens a dedicated Edge or Chrome app window.

The app requires Node.js 22.13 or newer. On a fresh checkout, run `npm install` in this folder before using the launcher. Use `npm test` to run the model tests.

Import a PDF or create a blank one from the library. **Files → Save PDF** stores the editable document and its `current.pdf` in `%LOCALAPPDATA%\Annotator\Documents`. **Export PDF** opens the save dialog in Downloads and uses the edits currently on screen. Drawing on the surrounding canvas keeps those marks in the editable document. The export clips them at the page edge. Text added with the Text tool stays selectable in the PDF.

Use **Keyboard shortcuts** in the library or Properties panel to change or reset the defaults. **Delete** and **Backspace** remove the selected annotations. With the Text tool, click for an expanding textbox or drag for a fixed-width textbox. Click outside the textbox or press **Ctrl+Enter** to finish editing.
