export function readbackTargets(report,selectedOnly=false) {
  const original="original/original.eprj3";
  if (["active-070","decision-080"].includes(report.format)) {
    if (report.baseline?.project!==original || report.selected?.project!=="selected/selected.eprj3") throw Error("Invalid saved project pair");
    return [["original",report.baseline],["selected",report.selected]];
  }
  if (report.baseline?.project!==original || typeof report.selected!=="string") throw new Error("Missing saved project identity");
  const paths = new Set([original]);
  if (!selectedOnly) {
    if (report.candidate?.project) paths.add(report.candidate.project);
    for (const step of report.steps??[]) if (step.project) paths.add(step.project);
  }
  paths.add(report.selected);
  return [...paths].map(project=>{
    const name=/^(original|trial(?:-[1-6])?)\/\1\.eprj3$/.exec(project)?.[1];
    if (!name) throw new Error("Only generated demo projects are supported");
    return [name,{project}];
  });
}
