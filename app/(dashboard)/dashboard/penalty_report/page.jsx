"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Upload,
} from "lucide-react";
import { motion } from "framer-motion";
import { validatePenaltyUploadName } from "@/lib/penaltyReportValidation";

const fileTypes = [
  {
    key: "equipment",
    category: "Equipment",
    title: "Equipment Penalty File",
    description: "One file per selected MMU; filename must include Equipment.",
  },
  {
    key: "checklist",
    category: "Checklist",
    title: "Checklist Penalty File",
    description:
      "One file per selected MMU; filename must include Checklist or Inspection.",
  },
];

const getTodayDateString = () => {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export default function PenaltyReportPage() {
  const [files, setFiles] = useState({ equipment: [], checklist: [] });
  const [mmuDetails, setMmuDetails] = useState([]);
  const [mmuLoading, setMmuLoading] = useState(true);
  const [mmuError, setMmuError] = useState("");
  const [selectedMmus, setSelectedMmus] = useState([]);
  const [mmuSearch, setMmuSearch] = useState("");
  const [selectedDate, setSelectedDate] = useState(getTodayDateString);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);
  const formRef = useRef(null);

  const validateFilesForSection = (selectedFiles, category) => {
    for (const file of selectedFiles) {
      const { error } = validatePenaltyUploadName(
        file.name,
        selectedMmus,
        category,
      );
      if (error) return error;
    }
    return "";
  };

  useEffect(() => {
    const loadMmuDetails = async () => {
      try {
        const response = await fetch("/api/mmu_details");
        if (!response.ok) {
          throw new Error("Unable to load MMU options.");
        }
        const data = await response.json();
        if (!Array.isArray(data)) {
          throw new Error("MMU options were returned in an invalid format.");
        }
        setMmuDetails(data);
        setMmuError("");
      } catch (error) {
        console.error("Error loading MMU options:", error);
        setMmuError(error.message || "Unable to load MMU options.");
      } finally {
        setMmuLoading(false);
      }
    };

    loadMmuDetails();
  }, []);

  const handleGenerate = async (event) => {
    event.preventDefault();
    if (!selectedMmus.length || !selectedDate) {
      setMessage({
        type: "error",
        text: "Please select at least one MMU and an audit date.",
      });
      return;
    }
    if (!files.equipment.length || !files.checklist.length) {
      setMessage({
        type: "error",
        text: "Please upload Equipment and Checklist files for the selected MMUs.",
      });
      return;
    }
    for (const fileType of fileTypes) {
      const error = validateFilesForSection(files[fileType.key], fileType.category);
      if (error) {
        setMessage({ type: "error", text: error });
        return;
      }
    }

    setLoading(true);
    setMessage(null);

    try {
      const formData = new FormData();
      files.equipment.forEach((file) => formData.append("equipment_files", file));
      files.checklist.forEach((file) => formData.append("checklist_files", file));
      selectedMmus.forEach((mmu) => formData.append("mmu_names", mmu));
      formData.append("audit_date", selectedDate);

      const response = await fetch("/api/audit/penalty-report", {
        method: "POST",
        body: formData,
        credentials: "include",
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || "Unable to generate the report.");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        response.headers
          .get("Content-Disposition")
          ?.match(/filename="?([^"]+)"?/i)?.[1] ||
        `Penalty_Report_${selectedMmus.length}_MMUs_${selectedDate}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      const missingData = response.headers.get("X-Medicine-Data-Missing");
      const missingList = missingData ? decodeURIComponent(missingData) : "";
      formRef.current?.reset();
      setFiles({ equipment: [], checklist: [] });
      setSelectedMmus([]);
      setMmuSearch("");
      setSelectedDate("");
      setMessage({
        type: missingList ? "warning" : "success",
        text: missingList
          ? `Report downloaded. Medicine audit/stock data was not found for: ${missingList}. Those rows are left blank in the Medicine tab.`
          : `Penalty Report and Medicine tabs for ${selectedMmus.length} MMU(s) on ${selectedDate} were generated and downloaded.`,
      });
    } catch (error) {
      console.error("Error generating penalty report:", error);
      setMessage({
        type: "error",
        text: error.message || "Unable to generate the report. Please try again.",
      });
    } finally {
      setLoading(false);
    }
  };

  const visibleMmus = mmuDetails.filter((mmu) =>
    mmu.mmu_name.toLowerCase().includes(mmuSearch.trim().toLowerCase()),
  );

  const toggleMmu = (mmuName) => {
    setSelectedMmus((current) =>
      current.includes(mmuName)
        ? current.filter((name) => name !== mmuName)
        : [...current, mmuName],
    );
    setMessage(null);
  };

  return (
    <div className="min-h-screen px-4 py-6 sm:px-6 lg:px-8">
      <motion.div
        initial={{ opacity: 0, y: -15 }}
        animate={{ opacity: 1, y: 0 }}
        className="mx-auto w-full max-w-5xl"
      >
        <div className="mb-6">
          <p className="text-[11px] font-semibold uppercase tracking-[0.26em] text-emerald-600">
            Report Builder
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">Penalty Report</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
            Select one or more MMUs for the same audit date. Upload a matching
            Equipment and Checklist/Inspection file for each selected MMU.
          </p>
        </div>

        <form
          ref={formRef}
          onSubmit={handleGenerate}
          className="rounded-4xl border border-slate-200/80 bg-white/90 p-5 shadow-[0_18px_50px_rgba(15,23,42,0.08)] backdrop-blur sm:p-7"
        >
          <div className="mb-6 grid gap-5 md:grid-cols-2">
            <section>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <Building2 size={16} className="text-slate-500" />
                  MMUs ({selectedMmus.length} selected)
                </h2>
                {selectedMmus.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMmus([]);
                      setMessage(null);
                    }}
                    className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
                  >
                    Clear selection
                  </button>
                )}
              </div>
              <input
                type="search"
                value={mmuSearch}
                onChange={(event) => setMmuSearch(event.target.value)}
                placeholder="Search MMU"
                disabled={mmuLoading || Boolean(mmuError)}
                className="mb-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100"
              />
              <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-300 bg-white p-2">
                {mmuLoading ? (
                  <p className="px-2 py-3 text-sm text-slate-500">Loading MMUs...</p>
                ) : mmuError ? (
                  <p className="px-2 py-3 text-sm text-red-600">{mmuError}</p>
                ) : visibleMmus.length ? (
                  visibleMmus.map((mmu) => (
                    <label
                      key={mmu.mmu_name}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-slate-700 hover:bg-emerald-50"
                    >
                      <input
                        type="checkbox"
                        checked={selectedMmus.includes(mmu.mmu_name)}
                        onChange={() => toggleMmu(mmu.mmu_name)}
                        className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
                      />
                      {mmu.mmu_name}
                    </label>
                  ))
                ) : (
                  <p className="px-2 py-3 text-sm text-slate-500">No MMUs found.</p>
                )}
              </div>
            </section>

            <label className="block">
              <span className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700">
                <Calendar size={16} className="text-slate-500" />
                Audit Date
              </span>
              <input
                type="date"
                value={selectedDate}
                onChange={(event) => {
                  setSelectedDate(event.target.value);
                  setMessage(null);
                }}
                required
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </label>
          </div>

          <p className="mb-5 text-xs leading-5 text-slate-500">
            Each selected MMU needs one file in each section. Every filename
            must include the MMU name and section name. Use Equipment for the
            Equipment section, and Checklist or Inspection for the Checklist
            section, for example Durg-MMU02_Inspection.xlsx.
          </p>

          <div className="grid gap-5 md:grid-cols-2">
            {fileTypes.map((fileType) => {
              const selectedFiles = files[fileType.key];
              return (
                <label
                  key={fileType.key}
                  className="flex min-h-52 cursor-pointer flex-col rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50/80 p-5 transition hover:border-emerald-400 hover:bg-emerald-50/40"
                >
                  <input
                    type="file"
                    multiple
                    accept=".xlsx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="sr-only"
                    onChange={(event) => {
                      const selectedFiles = Array.from(event.target.files || []);
                      setFiles((current) => ({
                        ...current,
                        [fileType.key]: selectedFiles,
                      }));
                      const error = validateFilesForSection(
                        selectedFiles,
                        fileType.category,
                      );
                      setMessage(error ? { type: "error", text: error } : null);
                    }}
                  />
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-900 text-white">
                    {selectedFiles.length ? <FileText size={19} /> : <Upload size={19} />}
                  </span>
                  <span className="mt-4 text-base font-semibold text-slate-900">
                    {fileType.title}
                  </span>
                  <span className="mt-1 text-sm leading-5 text-slate-500">
                    {fileType.description}
                  </span>
                  <span className="mt-auto truncate pt-5 text-sm font-medium text-emerald-700">
                    {selectedFiles.length
                      ? `${selectedFiles.length} file(s) selected`
                      : "Choose .xlsx or text-based .pdf files"}
                  </span>
                  {selectedFiles.map((file) => (
                    <span
                      key={`${file.name}-${file.lastModified}`}
                      className="truncate text-xs text-slate-500"
                    >
                      {file.name}
                    </span>
                  ))}
                </label>
              );
            })}
          </div>

          <div className="mt-5 flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-5 text-slate-600">
            <FileSpreadsheet size={18} className="mt-0.5 shrink-0 text-slate-500" />
            <p>
              The Medicine tab uses each MMU and audit date to find matching
              records in the app&apos;s existing Excess &amp; Shortage data.
            </p>
          </div>

          {message && (
            <div
              role="status"
              aria-live="polite"
              className={`mt-5 flex items-start gap-3 rounded-2xl border p-4 text-sm leading-5 ${
                message.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : message.type === "warning"
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-red-200 bg-red-50 text-red-700"
              }`}
            >
              {message.type === "success" ? (
                <CheckCircle size={18} className="mt-0.5 shrink-0" />
              ) : (
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
              )}
              <span>{message.text}</span>
            </div>
          )}

          <div className="mt-6 flex justify-end">
            <button
              type="submit"
              disabled={loading || mmuLoading || Boolean(mmuError)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 font-semibold text-white shadow-lg transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-emerald-400 sm:w-auto"
            >
              {loading ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <Download size={18} />
              )}
              {loading ? "Preparing workbook..." : "Generate & Download Excel"}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
