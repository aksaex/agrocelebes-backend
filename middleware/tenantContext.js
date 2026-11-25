function tenantContext(req, res, next) {
  if (!req.user) {
    return next();
  }

  if (req.user.role === 'admin') {
    req.user.workspace_id = null;
    req.workspaceId = null;
    req.isAdmin = true;
    return next();
  }

  if (typeof req.user.workspace_id !== 'string' || req.user.workspace_id.trim() === '') {
    return res.status(403).json({ pesan: 'Akses ditolak! Workspace pengguna tidak tersedia.' });
  }

  req.workspaceId = req.user.workspace_id;
  req.isAdmin = false;
  next();
}

module.exports = tenantContext;
