function hitungSkorPortofolio(user) {
  const harvestHistory = Array.isArray(user?.riwayat_panen)
    ? user.riwayat_panen
    : [];
  if (harvestHistory.length === 0) {
    return 50;
  }

  const farmingYears = Number(user.lama_berusaha_tani);
  const duration = Number.isFinite(farmingYears) && farmingYears > 0
    ? farmingYears
    : 1;
  const successfulHarvests = harvestHistory.filter(harvest => (
    Number.isFinite(Number(harvest?.volume_ton)) && Number(harvest.volume_ton) > 0
  )).length;
  const successRatio = Math.min(1, successfulHarvests / duration);
  const hasFinancialRecords = Array.isArray(user.catatan_keuangan) &&
    user.catatan_keuangan.length > 0;

  return Math.min(
    90,
    70 + Math.round(successRatio * 10) + (hasFinancialRecords ? 10 : 0)
  );
}

module.exports = { hitungSkorPortofolio };
