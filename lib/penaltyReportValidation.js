const normalizeFileName = (fileName) =>
  String(fileName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const fileNameContainsMmu = (fileName, mmuName) => {
  const normalizedFileName = normalizeFileName(fileName).replace(/\s/g, "");
  const normalizedMmuName = String(mmuName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  let matchIndex = normalizedFileName.indexOf(normalizedMmuName);

  while (matchIndex !== -1) {
    const followingCharacter =
      normalizedFileName[matchIndex + normalizedMmuName.length];
    if (!followingCharacter || !/\d/.test(followingCharacter)) return true;
    matchIndex = normalizedFileName.indexOf(
      normalizedMmuName,
      matchIndex + normalizedMmuName.length,
    );
  }

  return false;
};

const getFileCategory = (fileName) => {
  const normalizedFileName = normalizeFileName(fileName);
  const hasEquipment = /\b(?:equipment|equip)\b/.test(normalizedFileName);
  const hasChecklist =
    /\bchecklist\b|\bcheck\s+list\b|\binspections?\b/.test(normalizedFileName);

  if (hasEquipment === hasChecklist) return null;
  return hasEquipment ? "Equipment" : "Checklist";
};

export const validatePenaltyUploadName = (
  fileName,
  selectedMmus,
  expectedCategory,
) => {
  const actualCategory = getFileCategory(fileName);
  if (!actualCategory) {
    return {
      error: `${fileName}: filename must identify the category as Equipment or Checklist/Inspection.`,
      mmuName: null,
    };
  }

  if (actualCategory !== expectedCategory) {
    const categoryName =
      actualCategory === "Checklist" ? "Checklist/Inspection" : actualCategory;
    return {
      error: `${fileName}: this is a ${categoryName} file. Upload it in the ${categoryName} section, not the ${expectedCategory} section.`,
      mmuName: null,
    };
  }

  if (!selectedMmus.length) return { error: null, mmuName: null };

  const matches = selectedMmus.filter((mmuName) =>
    fileNameContainsMmu(fileName, mmuName),
  );
  if (matches.length !== 1) {
    const example = selectedMmus.length === 1 ? ` (${selectedMmus[0]})` : "";
    return {
      error: `${fileName}: filename must include exactly one selected MMU name${example}.`,
      mmuName: null,
    };
  }

  return { error: null, mmuName: matches[0] };
};
