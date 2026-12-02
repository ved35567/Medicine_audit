const normalizeCode = (value) =>
  String(value || "")
    .trim()
    .toUpperCase();

export function getExcessShortageItems(auditRecord, stockImport, status) {
  const stockMap = new Map(
    (stockImport?.medicines || []).map((item) => [
      normalizeCode(item.drug_code),
      Number(item.application_stock || 0),
    ]),
  );

  return (Array.isArray(auditRecord?.medicines) ? auditRecord.medicines : [])
    .filter((medicine) => {
      const applicationStock = Number(
        stockMap.get(normalizeCode(medicine.drug_code)) ?? 0,
      );
      const physicalStock = Number(medicine.physical_quantity || 0);
      const computedStatus =
        physicalStock > applicationStock
          ? "excess"
          : physicalStock < applicationStock
            ? "shortage"
            : "equal";

      return (
        computedStatus === status &&
        Math.abs(applicationStock - physicalStock) >= 100
      );
    })
    .map((medicine) => {
      const applicationStock = Number(
        stockMap.get(normalizeCode(medicine.drug_code)) ?? 0,
      );
      const physicalStock = Number(medicine.physical_quantity || 0);

      return `${medicine.medicine_name}:${Math.abs(applicationStock - physicalStock)}`;
    });
}
