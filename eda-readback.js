const pageId = __CLI__.args?.pageId;
if (!/^[a-f0-9]{16}$/i.test(pageId ?? "")) throw new Error("A generated demo page ID is required");
let available;
for (let attempt = 0; attempt < 24; attempt++) {
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  available = Array.isArray(pages) && pages.some(page => page.uuid === pageId);
  if (available) break;
  await new Promise(resolve => setTimeout(resolve, 250));
}
if (!available) throw new Error("The intended demo page did not become available");
const tab = await eda.dmt_EditorControl.openDocument(pageId);
if (!tab || !await eda.dmt_EditorControl.activateDocument(tab)) {
  throw new Error("Could not activate the exact demo schematic");
}
if (typeof eda.dmt_EditorControl.waitForDocumentReady === "function") {
  await eda.dmt_EditorControl.waitForDocumentReady(tab);
}
const page = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (page?.uuid !== pageId) throw new Error("The active page ID does not match the demo");
const file = await eda.sch_ManufactureData.getNetlistFile("eda-readback.enet", "JLCEDA");
if (!file) throw new Error("The editor did not export a schematic netlist");
return { pageId, netlist: await file.text() };
