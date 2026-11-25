const DEFAULT_WORKSPACE_ID = 'KOPDES_LAWALLU';

function workspaceFilter(req, filter = {}) {
  if (req.isAdmin) {
    return filter;
  }

  return { ...filter, workspace_id: req.workspaceId };
}

module.exports = { DEFAULT_WORKSPACE_ID, workspaceFilter };
