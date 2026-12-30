"use strict";

const os = require("node:os");
const path = require("node:path");
const { HubService } = require("./lib/service");
const { registerMcpTools } = require("./lib/tools");

let serviceInstance = null;

function getService() {
  if (serviceInstance) {
    return serviceInstance;
  }
  const utoolsApi = window.utools;
  const dataDir =
    utoolsApi && typeof utoolsApi.getPluginLocalDataPath === "function"
      ? utoolsApi.getPluginLocalDataPath()
      : path.join(os.tmpdir(), "utools-lark-contact-hub-data");
  const tempDir =
    utoolsApi && typeof utoolsApi.getPluginTempPath === "function"
      ? utoolsApi.getPluginTempPath()
      : path.join(os.tmpdir(), "utools-lark-contact-hub-temp");
  const dbStorage = utoolsApi ? utoolsApi.dbStorage : null;
  const openExternal =
    utoolsApi && typeof utoolsApi.shellOpenExternal === "function"
      ? (url) => utoolsApi.shellOpenExternal(url)
      : null;

  serviceInstance = new HubService({
    dataDir,
    tempDir,
    dbStorage,
    openExternal,
  });
  return serviceInstance;
}

if (typeof window !== "undefined" && window.utools) {
  registerMcpTools(window.utools, getService);

  window.utools.onPluginReady(() => {
    const svc = getService();
    svc.warmupAndStartBackgroundSync().catch(() => {});
  });

  window.utools.onPluginOut((isKill) => {
    if (isKill && serviceInstance) {
      serviceInstance.stopBackgroundLoop();
    }
  });
}

window.services = {
  getSnapshot: () => {
    const svc = getService();
    const cfg = svc.config();
    return {
      config: cfg,
      counts: svc.store.counts(),
      selfOpenId: svc.selfOpenId(),
      cliPath: svc.backend.findLarkCli(cfg.lark_cli_path),
    };
  },

  searchLocal: (query, scope = "all", limit = 40) => {
    return getService().localCandidates(query, scope, limit);
  },

  searchOnline: (query, scope = "all", limit = 40) => {
    return getService().searchHybrid(query, scope, limit);
  },

  triggerIdleRefresh: () => {
    getService().maybeTriggerIdleRefresh();
  },

  syncDirectory: () => {
    return getService().syncDirectory();
  },

  authStatus: () => {
    return getService().authStatus();
  },

  startLogin: (extraScopes) => {
    return getService().startLogin(extraScopes);
  },

  updateConfig: (patch) => {
    return getService().updateConfig(patch);
  },

  readConversation: (target, limit) => {
    return getService().readConversation(target, limit);
  },

  listChatMembers: (target) => {
    return getService().listChatMembers(target);
  },

  formatReference: (candidate, formatOverride) => {
    return getService().formatReference(candidate, formatOverride);
  },

  touchCandidate: (kind, id, name, p2pChatId) => {
    getService().touchCandidate(kind, id, name, p2pChatId);
  },

  openExternal: (url) => {
    if (window.utools && typeof window.utools.shellOpenExternal === "function") {
      return window.utools.shellOpenExternal(url);
    }
    return Promise.resolve();
  },

  onStoreChange: (callback) => {
    return getService().subscribe(callback);
  },
};
