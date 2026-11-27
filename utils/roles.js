const LEGACY_ROLE_MAP = {
  pembeli: 'kud',
  kopdes: 'kud',
  kios: 'kud',
  logistik: 'kud'
};

const VALID_ROLES = ['petani', 'kud', 'pabrik', 'admin'];
const KUD_ROLE_VALUES = ['kud', 'kopdes', 'pembeli', 'kios', 'logistik'];

const normalizeRole = (role) => {
  if (!role || typeof role !== 'string') return null;
  const normalized = role.toLowerCase().trim();
  return LEGACY_ROLE_MAP[normalized] || normalized;
};

const isValidRole = (role) => VALID_ROLES.includes(normalizeRole(role));

module.exports = {
  VALID_ROLES,
  KUD_ROLE_VALUES,
  normalizeRole,
  isValidRole
};