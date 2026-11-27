function requireFiniteNumber(value, fieldName, { positive = false } = {}) {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    throw new TypeError(`${fieldName} must be a finite${positive ? ' positive' : ''} number.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || (positive && number <= 0)) {
    throw new TypeError(`${fieldName} must be a finite${positive ? ' positive' : ''} number.`);
  }
  return number;
}

function calculateSettlement(contract, allocations, tonaseAktual, hargaSpot, mode = 'normal') {
  if (!contract || typeof contract !== 'object') {
    throw new TypeError('A contract is required to calculate settlement.');
  }
  if (!Array.isArray(allocations)) {
    throw new TypeError('Allocations must be an array.');
  }
  if (!['normal', 'gagal_panen_parsial'].includes(mode)) {
    throw new TypeError('Settlement mode is not supported.');
  }

  const hargaDasar = requireFiniteNumber(contract.harga_dasar_kg, 'harga_dasar_kg', { positive: true });
  const actualTonnage = requireFiniteNumber(tonaseAktual, 'tonase_aktual_kg', { positive: true });
  const spotPrice = requireFiniteNumber(hargaSpot, 'harga_spot_kg', { positive: true });
  const totalInput = Math.round(allocations.reduce((total, allocation) => {
    if (!allocation || typeof allocation !== 'object') {
      throw new TypeError('Each allocation must be an object.');
    }
    const amount = requireFiniteNumber(allocation.jumlah_rp, 'allocation.jumlah_rp');
    if (amount < 0) {
      throw new TypeError('allocation.jumlah_rp cannot be negative.');
    }
    return total + amount;
  }, 0));

  const finalPrice = Math.max(hargaDasar, hargaDasar + 0.5 * (spotPrice - hargaDasar));
  const grossRevenue = Math.round(actualTonnage * finalPrice);
  const inputRepaid = mode === 'gagal_panen_parsial'
    ? Math.min(totalInput, grossRevenue)
    : totalInput;
  const rolloverPrincipal = mode === 'gagal_panen_parsial'
    ? totalInput - inputRepaid
    : 0;
  let availableAfterInput = Math.max(0, grossRevenue - inputRepaid);
  const platformFeeDue = Math.round(grossRevenue * 0.015);
  const platformFee = mode === 'gagal_panen_parsial'
    ? Math.min(platformFeeDue, availableAfterInput)
    : platformFeeDue;
  availableAfterInput = Math.max(0, availableAfterInput - platformFee);
  const kopdesFeeDue = Math.round(grossRevenue * 0.01);
  const kopdesFee = mode === 'gagal_panen_parsial'
    ? Math.min(kopdesFeeDue, availableAfterInput)
    : kopdesFeeDue;
  const totalDeduction = inputRepaid + platformFee + kopdesFee;
  const contractedQuotaKg = Number(contract.kuota_ton || 0) * 1000;
  const rolloverQuota = mode === 'gagal_panen_parsial'
    ? Math.max(0, contractedQuotaKg - actualTonnage)
    : 0;

  return {
    settlement_mode: mode,
    tonase_aktual_kg: actualTonnage,
    harga_spot_kg: spotPrice,
    harga_final_kg: finalPrice,
    gross_revenue_rp: grossRevenue,
    total_input_rp: totalInput,
    input_repaid_rp: inputRepaid,
    rollover_pokok_input_rp: rolloverPrincipal,
    rollover_kuota_kg: rolloverQuota,
    rollover_interest_rp: 0,
    total_deduction_rp: totalDeduction,
    platform_fee_rp: platformFee,
    kopdes_fee_rp: kopdesFee,
    net_income_petani_rp: mode === 'gagal_panen_parsial'
      ? Math.max(0, grossRevenue - totalDeduction)
      : grossRevenue - totalDeduction
  };
}

module.exports = { calculateSettlement };
