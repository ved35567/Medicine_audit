import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import pdfParse from "pdf-parse";
import mongoose from "mongoose";
import { mmuData } from "@/data/mmu.js";
import MedicineAudit from "@/models/MedicineAudit";
import StockImport from "@/models/MedicineStockItem";
import { getExcessShortageItems } from "@/lib/excessShortage";
import { validatePenaltyUploadName } from "@/lib/penaltyReportValidation";

export const runtime = "nodejs";

const maxFileSize = 20 * 1024 * 1024;
const headerFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF9DC3E6" } };
const thinBorder = {
  top: { style: "thin", color: { argb: "FF000000" } },
  left: { style: "thin", color: { argb: "FF000000" } },
  bottom: { style: "thin", color: { argb: "FF000000" } },
  right: { style: "thin", color: { argb: "FF000000" } },
};

const normalizeHeader = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const headerAliases = {
  vendor: ["vendor", "vendorname", "agency", "agencyname"],
  mmu: ["mmuno", "mmuname", "mmunumber", "mmu", "unit", "unitname"],
  phase: ["phase"],
  date: ["auditdate", "incidentdate", "date", "auditdateddmmmyyyy"],
  type: ["incidenttype", "category", "penaltytype"],
  details: [
    "listoffunctionalnonavailabledetails",
    "functionaldetails",
    "nonavailabledetails",
    "nonfunctionaldetails",
    "incidentdetails",
    "incidentdescription",
    "equipmentname",
    "equipment",
    "checklistparameter",
    "checklist",
    "checklistitem",
    "finding",
    "issue",
    "description",
    "remarks",
    "remark",
    "details",
  ],
  amount: [
    "penaltyamountrs",
    "penaltyamountinr",
    "penaltyamountinrs",
    "penaltyamount",
    "penalty",
    "fineamount",
    "fine",
    "amount",
  ],
};

const valueAsText = (value) => {
  if (value && typeof value === "object") {
    if (value.text) return String(value.text);
    if (Array.isArray(value.richText)) {
      return value.richText.map((item) => item.text || "").join("");
    }
    if ("result" in value) return valueAsText(value.result);
  }
  return value == null ? "" : String(value).trim();
};

const parseDate = (value) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }

  if (typeof value === "number" && value >= 20000 && value <= 80000) {
    return new Date((value - 25569) * 86400000).toISOString().slice(0, 10);
  }

  const text = valueAsText(value);
  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (match) {
    return normalizeDateParts(match[1], match[2], match[3]);
  }

  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (match) {
    const year = match[3].length === 2 ? `20${match[3]}` : match[3];
    return normalizeDateParts(year, match[2], match[1]);
  }

  return "";
};

const normalizeDateParts = (year, month, day) => {
  const normalized = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(`${normalized}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === normalized
    ? normalized
    : "";
};

const parseAmount = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const match = valueAsText(value).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
};

const findHeaderMap = (row) => {
  const values = new Map();
  row.eachCell({ includeEmpty: false }, (cell, column) => {
    values.set(normalizeHeader(valueAsText(cell.value)), column);
  });

  const columns = {};
  for (const [field, aliases] of Object.entries(headerAliases)) {
    columns[field] = [...values.entries()].find(([header]) =>
      aliases.includes(header),
    )?.[1];
  }

  return columns.details && columns.amount ? columns : null;
};

const isHeaderRow = (row) =>
  row.values.some((value) =>
    ["mmu no", "mmu name", "incident type", "penalty amount"].includes(
      String(value || "").trim().toLowerCase(),
    ),
  );

const parseWorkbookFile = async (
  file,
  incidentType,
  selectedMmu,
  selectedDate,
  mmuMetadata,
) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
  const records = [];
  let hasPenaltyColumns = false;

  for (const worksheet of workbook.worksheets) {
    let columns = null;
    let headerRowNumber = 0;
    for (let rowNumber = 1; rowNumber <= Math.min(worksheet.rowCount, 30); rowNumber++) {
      columns = findHeaderMap(worksheet.getRow(rowNumber));
      if (columns) {
        headerRowNumber = rowNumber;
        break;
      }
    }
    if (!columns) continue;
    hasPenaltyColumns = true;

    for (let rowNumber = headerRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber++) {
      const row = worksheet.getRow(rowNumber);
      if (
        row.values.some((value) =>
          /^(?:grand\s+)?total$/i.test(valueAsText(value)),
        )
      ) {
        continue;
      }
      if (isHeaderRow(row)) continue;

      const field = (name) =>
        columns[name] ? row.getCell(columns[name]).value : "";
      const sourceMmu = valueAsText(field("mmu"));
      const sourceDate = valueAsText(field("date"));
      const sourceVendor = valueAsText(field("vendor"));
      const sourcePhase = valueAsText(field("phase"));
      const sourceType = valueAsText(field("type"));
      const details = valueAsText(field("details"));
      const amount = parseAmount(field("amount"));
      if (amount === null || amount === 0) continue;

      const parsedDate = parseDate(field("date"));
      if (sourceDate && !parsedDate) {
        throw new Error(
          `Invalid incident date on worksheet "${worksheet.name}", row ${rowNumber}.`,
        );
      }
      if (!details) {
        throw new Error(
          `Incomplete penalty data on worksheet "${worksheet.name}", row ${rowNumber}.`,
        );
      }

      records.push({
        vendor: sourceVendor || mmuMetadata.vendor,
        mmuName: sourceMmu || selectedMmu,
        phase: sourcePhase || mmuMetadata.phase,
        auditDate: parsedDate || selectedDate,
        incidentType: sourceType || incidentType,
        details,
        amount,
      });
    }
  }

  if (!hasPenaltyColumns) {
    throw new Error(
      "No penalty columns were found. Check that the workbook has an incident description and penalty amount column.",
    );
  }

  return records;
};

const parsePdfFile = async (
  file,
  incidentType,
  selectedMmu,
  selectedDate,
  mmuMetadata,
) => {
  const parsed = await pdfParse(Buffer.from(await file.arrayBuffer()));
  if (!parsed.text.trim()) {
    throw new Error(
      "No readable text was found. Use a text-based PDF with penalty details.",
    );
  }
  const lines = parsed.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const blocks = [];
  let currentBlock = "";

  for (const line of lines) {
    if (/grand\s*total/i.test(line)) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = "";
      continue;
    }
    if (/\b(?:MMU\s*(?:No\.?|Name)|Incident\s+Date|Incident\s+Description)\b/i.test(line)) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = "";
      continue;
    }
    if (
      /\b[\w.-]*MMU[\w.-]*\b/i.test(line) ||
      /\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/.test(line)
    ) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = line;
    } else if (currentBlock) {
      currentBlock += ` ${line}`;
    }
  }
  if (currentBlock) blocks.push(currentBlock);

  const parsedBlocks = blocks.map((block) => {
    const mmuMatch = block.match(/\b[\w.-]*MMU[\w.-]*\b/i);
    const dateMatch =
      block.match(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/) ||
      block.match(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/);
    const amountMatch = block.match(/(?:₹\s*)?(-?\d[\d,]*(?:\.\d+)?)(?:\s*\/-)?\s*$/);
    const amount = amountMatch ? parseAmount(amountMatch[1]) : null;
    if (amount === 0) return { amount };

    const beforeMmu = mmuMatch
      ? block.slice(0, mmuMatch.index).trim().split(/\s+/)
      : [];
    while (beforeMmu.length && /^\d+[.)]?$/.test(beforeMmu[0])) beforeMmu.shift();
    const afterMmu = mmuMatch && dateMatch
      ? block.slice(mmuMatch.index + mmuMatch[0].length, dateMatch.index)
      : "";
    const phaseMatch = afterMmu.match(/\b\d+\b/);
    let details = dateMatch
      ? block
          .slice(
            dateMatch.index + dateMatch[0].length,
            amountMatch ? amountMatch.index : block.length,
          )
          .trim()
      : block
          .slice(0, amountMatch ? amountMatch.index : block.length)
          .trim()
          .replace(/^\d+[.)]?\s*/, "");
    details = details.replace(/^(?:Equipment|Checklist)\s+/i, "");

    if (!details) return null;
    if (amount === null) return { amount: null };
    return {
      vendor: beforeMmu.join(" ") || mmuMetadata.vendor,
      mmuName: mmuMatch?.[0] || selectedMmu,
      phase: phaseMatch?.[0] || mmuMetadata.phase,
      auditDate: (dateMatch && parseDate(dateMatch[0])) || selectedDate,
      incidentType,
      details,
      amount,
    };
  });
  const parsedRecords = parsedBlocks.filter(Boolean);

  if (parsedRecords.length !== blocks.length) {
    throw new Error(
      "Penalty rows could not all be read. Use a text-based PDF with MMU, date, details, and amount on each row.",
    );
  }

  const records = parsedRecords.filter(
    (record) => record.amount !== null && record.amount !== 0,
  );
  return records;
};

const parseInputFile = async (
  file,
  incidentType,
  selectedMmu,
  selectedDate,
  mmuMetadata,
) => {
  if (!file || typeof file.arrayBuffer !== "function") {
    const error = new Error(`The ${incidentType} file is required.`);
    error.status = 400;
    throw error;
  }
  if (file.size > maxFileSize) {
    const error = new Error(`${file.name} is larger than the 20 MB limit.`);
    error.status = 400;
    throw error;
  }

  const extension = file.name.split(".").pop()?.toLowerCase();
  if (!["pdf", "xlsx"].includes(extension)) {
    const error = new Error(`${file.name}: upload an .xlsx or text-based .pdf file.`);
    error.status = 400;
    throw error;
  }

  try {
    return extension === "pdf"
      ? await parsePdfFile(
          file,
          incidentType,
          selectedMmu,
          selectedDate,
          mmuMetadata,
        )
      : await parseWorkbookFile(
          file,
          incidentType,
          selectedMmu,
          selectedDate,
          mmuMetadata,
        );
  } catch (cause) {
    const error = new Error(`${file.name}: ${cause.message}`);
    error.status = 400;
    throw error;
  }
};

const groupRecords = (records) => {
  const groups = new Map();

  for (const record of records) {
    const key = `${record.mmuName.toLowerCase()}|${record.auditDate}`;
    if (!groups.has(key)) {
      groups.set(key, {
        mmuName: record.mmuName,
        auditDate: record.auditDate,
        vendor: record.vendor,
        phase: record.phase,
        records: [],
      });
    }
    const group = groups.get(key);
    group.vendor ||= record.vendor;
    group.phase ||= record.phase;
    group.records.push(record);
  }

  return [...groups.values()];
};

const applyCellStyle = (cell, horizontal = "center", wrapText = false) => {
  cell.font = { name: "Calibri", size: 11, color: { argb: "FF000000" } };
  cell.border = thinBorder;
  cell.alignment = { horizontal, vertical: "middle", wrapText };
};

const setRowValues = (row, startColumn, values) => {
  values.forEach((value, index) => {
    row.getCell(startColumn + index).value = value;
  });
};

const addPenaltySheet = (workbook, groups) => {
  const worksheet = workbook.addWorksheet("Penalty Report");
  worksheet.columns = [
    { width: 7 },
    { width: 9 },
    { width: 18 },
    { width: 7 },
    { width: 14 },
    { width: 16 },
    { width: 66 },
    { width: 16 },
  ];

  const headerValues = [
    "S. No.",
    "Vendor",
    "MMU No.",
    "Phase",
    "Audit Date",
    "Incident Type",
    "List of Functional/Non-Available Details",
    "Penalty Amount ( Rs )",
  ];
  let rowNumber = 1;

  for (const group of groups) {
    const header = worksheet.getRow(rowNumber++);
    setRowValues(header, 1, headerValues);
    header.height = 32;
    for (let column = 1; column <= 8; column++) {
      const cell = header.getCell(column);
      applyCellStyle(cell, "center", true);
      cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FF000000" } };
      cell.fill = headerFill;
    }

    let total = 0;
    group.records.forEach((record, index) => {
      const row = worksheet.getRow(rowNumber++);
      setRowValues(row, 1, [
        index + 1,
        record.vendor || group.vendor,
        group.mmuName,
        record.phase || group.phase,
        record.auditDate,
        record.incidentType,
        record.details,
        record.amount,
      ]);
      const [year, month, day] = record.auditDate.split("-").map(Number);
      row.getCell(5).value = new Date(Date.UTC(year, month - 1, day));
      row.getCell(5).numFmt = "dd-mm-yyyy";
      total += record.amount;
      row.height = Math.max(22, Math.ceil(record.details.length / 66) * 16);
      for (let column = 1; column <= 8; column++) {
        applyCellStyle(row.getCell(column), column === 7 ? "left" : "center", true);
      }
    });

    const totalRow = worksheet.getRow(rowNumber++);
    worksheet.mergeCells(rowNumber - 1, 1, rowNumber - 1, 7);
    totalRow.getCell(1).value = "Grand Total";
    totalRow.getCell(8).value = group.records.length ? total : "";
    totalRow.height = 22;
    applyCellStyle(totalRow.getCell(1), "center");
    applyCellStyle(totalRow.getCell(8), "center");
    totalRow.getCell(1).font = { name: "Calibri", size: 11, bold: true };
    totalRow.getCell(8).font = { name: "Calibri", size: 11, bold: true };
    rowNumber++;
  }

  worksheet.pageSetup = {
    paperSize: 9,
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.25, right: 0.25, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 },
  };
  worksheet.views = [{ state: "frozen", xSplit: 0, ySplit: 1, activeCell: "A2" }];
  return worksheet;
};

const getMedicineData = async (group) => {
  if (!group.auditDate) return null;

  const start = new Date(`${group.auditDate}T00:00:00+05:30`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const audits = await MedicineAudit.find({
    mmu_name: group.mmuName.trim(),
    $or: [
      { createdAt: { $gte: start, $lt: end } },
      { audit_date: { $gte: start, $lt: end } },
    ],
  })
    .sort({ createdAt: -1 })
    .lean();

  if (!audits.length) return null;
  const stockImports = await StockImport.find({
    audit_id: { $in: audits.map((audit) => audit._id) },
  }).lean();
  const stockByAuditId = new Map(
    stockImports.map((stockImport) => [String(stockImport.audit_id), stockImport]),
  );
  const audit = audits.find((record) => stockByAuditId.has(String(record._id)));
  if (!audit) return null;

  const stockImport = stockByAuditId.get(String(audit._id));
  return {
    excess: getExcessShortageItems(audit, stockImport, "excess"),
    shortage: getExcessShortageItems(audit, stockImport, "shortage"),
  };
};

const addMedicineSheet = (workbook, groups, medicineData) => {
  const worksheet = workbook.addWorksheet("Medicine");
  worksheet.columns = [
    { width: 10 },
    { width: 22 },
    { width: 20 },
    { width: 80 },
  ];
  const headers = [
    "S. No.",
    "MMU No.",
    "Excess/ Shortage",
    "Medicine Name & Quantity",
  ];
  let rowNumber = 1;

  groups.forEach((group, groupIndex) => {
    const header = worksheet.getRow(rowNumber++);
    setRowValues(header, 1, headers);
    header.height = 30;
    for (let column = 1; column <= 4; column++) {
      const cell = header.getCell(column);
      applyCellStyle(cell, "center", true);
      cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FF000000" } };
      cell.fill = headerFill;
    }

    const data = medicineData[groupIndex];
    for (const [index, status] of ["Excess", "Shortage"].entries()) {
      const row = worksheet.getRow(rowNumber++);
      const values = data?.[status.toLowerCase()] || [];
      const medicineText = values.join(", ");
      const medicineRichText = values.flatMap((value, valueIndex) => {
        const separatorIndex = value.lastIndexOf(":");
        const parts = valueIndex ? [{ text: ", " }] : [];
        if (separatorIndex < 0) {
          return [...parts, { text: value }];
        }

        return [
          ...parts,
          { text: value.slice(0, separatorIndex + 1) },
          {
            text: value.slice(separatorIndex + 1),
            font: { bold: true },
          },
        ];
      });
      setRowValues(row, 1, [
        index + 1,
        group.mmuName,
        status,
        medicineRichText.length ? { richText: medicineRichText } : "",
      ]);
      row.height = Math.max(24, Math.ceil(medicineText.length / 70) * 15);
      for (let column = 1; column <= 4; column++) {
        applyCellStyle(row.getCell(column), column === 4 ? "left" : "center", true);
      }
    }

    if (groupIndex < groups.length - 1) rowNumber++;
  });

  worksheet.pageSetup = {
    paperSize: 9,
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
  };
  worksheet.views = [{ state: "frozen", xSplit: 0, ySplit: 1, activeCell: "A2" }];
};

const createBadRequest = (message) => {
  const error = new Error(message);
  error.status = 400;
  return error;
};

const assignFilesToMmus = (files, selectedMmus, incidentType) => {
  if (!files.length) return new Map();

  const assignments = new Map();
  for (const file of files) {
    if (!file || typeof file.arrayBuffer !== "function") {
      throw createBadRequest(`One of the ${incidentType} uploads is not a valid file.`);
    }

    const { error, mmuName } = validatePenaltyUploadName(
      file.name,
      selectedMmus,
      incidentType,
    );
    if (error) throw createBadRequest(error);
    if (assignments.has(mmuName)) {
      throw createBadRequest(
        `More than one ${incidentType} file was uploaded for ${mmuName}.`,
      );
    }
    assignments.set(mmuName, file);
  }

  return assignments;
};

export async function POST(request) {
  try {
    const formData = await request.formData();
    const selectedMmus = [
      ...new Set(
        formData
          .getAll("mmu_names")
          .map((value) => String(value).trim())
          .filter(Boolean),
      ),
    ];
    if (!selectedMmus.length) {
      const legacyMmu = String(formData.get("mmu_name") || "").trim();
      if (legacyMmu) selectedMmus.push(legacyMmu);
    }
    const selectedDate = String(formData.get("audit_date") || "").trim();
    const date = new Date(`${selectedDate}T00:00:00.000Z`);

    if (!selectedMmus.length) {
      return NextResponse.json({ error: "Please select at least one MMU." }, { status: 400 });
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ||
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== selectedDate
    ) {
      return NextResponse.json(
        { error: "Please select a valid audit date." },
        { status: 400 },
      );
    }

    const mmuByName = new Map();
    for (const selectedMmu of selectedMmus) {
      const mmu = mmuData.find(
        (item) => item.mmu_name.toLowerCase() === selectedMmu.toLowerCase(),
      );
      if (!mmu) {
        return NextResponse.json(
          { error: `Please select a valid MMU: ${selectedMmu}.` },
          { status: 400 },
        );
      }
      mmuByName.set(selectedMmu, mmu);
    }

    const equipmentFiles = formData.getAll("equipment_files");
    const checklistFiles = formData.getAll("checklist_files");
    if (!equipmentFiles.length && formData.get("equipment")) {
      equipmentFiles.push(formData.get("equipment"));
    }
    if (!checklistFiles.length && formData.get("checklist")) {
      checklistFiles.push(formData.get("checklist"));
    }
    const equipmentByMmu = assignFilesToMmus(
      equipmentFiles,
      selectedMmus,
      "Equipment",
    );
    const checklistByMmu = assignFilesToMmus(
      checklistFiles,
      selectedMmus,
      "Checklist",
    );

    const selectedRecords = [];
    for (const selectedMmu of selectedMmus) {
      const mmu = mmuByName.get(selectedMmu);
      const mmuMetadata = {
        vendor: mmu.mmu_vendor_name || "",
        phase: String(mmu.phase || "").replace(/^phase[-\s]*/i, ""),
      };
      const equipmentFile = equipmentByMmu.get(selectedMmu);
      const checklistFile = checklistByMmu.get(selectedMmu);
      const equipmentRecords = equipmentFile
        ? await parseInputFile(
            equipmentFile,
            "Equipment",
            selectedMmu,
            selectedDate,
            mmuMetadata,
          )
        : [];
      const checklistRecords = checklistFile
        ? await parseInputFile(
            checklistFile,
            "Checklist",
            selectedMmu,
            selectedDate,
            mmuMetadata,
          )
        : [];
      const matchingEquipment = equipmentRecords.filter(
        (record) =>
          record.mmuName.toLowerCase() === selectedMmu.toLowerCase() &&
          record.auditDate === selectedDate,
      );
      const matchingChecklist = checklistRecords.filter(
        (record) =>
          record.mmuName.toLowerCase() === selectedMmu.toLowerCase() &&
          record.auditDate === selectedDate,
      );
      if (
        !matchingEquipment.length &&
        !matchingChecklist.length &&
        (equipmentRecords.length || checklistRecords.length)
      ) {
        throw createBadRequest(
          `No penalty rows were found for ${selectedMmu} on ${selectedDate}.`,
        );
      }
      selectedRecords.push(...matchingEquipment, ...matchingChecklist);
    }
    const groupsByMmuAndDate = new Map(
      groupRecords(selectedRecords).map((group) => [
        `${group.mmuName.toLowerCase()}|${group.auditDate}`,
        group,
      ]),
    );
    const groups = selectedMmus.map((selectedMmu) => {
      const groupKey = `${selectedMmu.toLowerCase()}|${selectedDate}`;
      const existingGroup = groupsByMmuAndDate.get(groupKey);
      if (existingGroup) return existingGroup;

      const mmu = mmuByName.get(selectedMmu);
      return {
        mmuName: selectedMmu,
        auditDate: selectedDate,
        vendor: mmu.mmu_vendor_name || "",
        phase: String(mmu.phase || "").replace(/^phase[-\s]*/i, ""),
        records: [],
      };
    });

    if (!mongoose.connections[0]?.readyState) {
      await mongoose.connect(process.env.MONGODB_URI);
    }

    const medicineData = await Promise.all(groups.map(getMedicineData));
    const missingMedicineData = groups
      .filter((_, index) => !medicineData[index])
      .map((group) => `${group.mmuName} (${group.auditDate || "date missing"})`);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Medicine Audit Management";
    addPenaltySheet(workbook, groups);
    addMedicineSheet(workbook, groups, medicineData);

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const filename =
      selectedMmus.length === 1
        ? `Penalty_Report_${selectedMmus[0].replace(/[^\w.-]+/g, "_")}_${selectedDate}.xlsx`
        : `Penalty_Report_${selectedMmus.length}_MMUs_${selectedDate}.xlsx`;
    return new Response(buffer, {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Medicine-Data-Missing": encodeURIComponent(missingMedicineData.join("; ")),
      },
    });
  } catch (error) {
    console.error("Error generating penalty report:", error);
    return NextResponse.json(
      { error: error.message || "Failed to generate penalty report." },
      { status: error.status || 500 },
    );
  }
}
