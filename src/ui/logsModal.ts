import {
  clearLogs,
  exportLogsJson,
  getErrorCount,
  getLogs,
  getNetworkInfo,
  getSessionId,
  isServerDiagnosticsEnabled,
  setServerDiagnosticsEnabled,
  subscribeLogs,
} from '../telemetry';
import {
  clearLogsBtn,
  closeLogsBtn,
  copyLogsBtn,
  downloadLogsBtn,
  logsBtn,
  logsErrCount,
  logsList,
  logsMetaLine,
  logsModal,
  sendDiagnosticsInput,
} from './dom';

function renderLogsUI(): void {
  const errCount = getErrorCount();
  logsErrCount.textContent = String(errCount);
  logsErrCount.style.display = errCount > 0 ? 'inline-flex' : 'none';

  if (logsModal.style.display === 'none') return;

  const net = getNetworkInfo();
  const netLabel = !isServerDiagnosticsEnabled()
    ? 'Sending off (kept on this device only)'
    : net
      ? `IP: ${net.ip}${net.city || net.country ? ` (${[net.city, net.country].filter(Boolean).join(', ')})` : ''}`
      : navigator.onLine
        ? 'Error reporting on (non-error logs stay local)'
        : 'Offline (local logs only)';
  logsMetaLine.textContent = `Session ${getSessionId()} · ${netLabel} · ${getLogs().length} events`;

  const entries = getLogs();
  logsList.innerHTML = '';

  if (entries.length === 0) {
    logsList.innerHTML = '<div class="empty-sub">No diagnostics recorded yet.</div>';
    return;
  }

  entries.forEach((entry) => {
    const card = document.createElement('div');
    card.className = `log-item ${entry.level === 'error' ? 'is-error' : ''}`;

    const top = document.createElement('div');
    top.className = 'log-item-top';

    const lvl = document.createElement('span');
    lvl.className = `log-lvl ${entry.level}`;
    lvl.textContent = entry.level;

    const evt = document.createElement('span');
    evt.className = 'log-evt';
    evt.textContent = entry.event;

    const sync = document.createElement('span');
    sync.className = 'log-sync';
    sync.textContent = entry.syncedToServer ? 'Synced' : 'Local';

    const tm = document.createElement('span');
    tm.className = 'log-time';
    tm.textContent = new Date(entry.clientTime).toLocaleTimeString();

    top.append(lvl, evt, sync, tm);
    card.appendChild(top);

    const detailLines: string[] = [];
    if (entry.timings) {
      detailLines.push(`timings: ${JSON.stringify(entry.timings)}`);
    }
    if (entry.context) {
      detailLines.push(`context: ${JSON.stringify(entry.context)}`);
    }
    if (entry.error) {
      detailLines.push(
        `error: ${entry.error.name}: ${entry.error.message}` +
          (entry.error.source ? ` [${entry.error.source}]` : '') +
          (entry.error.stack ? `\n${entry.error.stack}` : ''),
      );
    }

    if (detailLines.length > 0) {
      const pre = document.createElement('pre');
      pre.className = 'log-details';
      pre.textContent = detailLines.join('\n');
      card.appendChild(pre);
    }

    logsList.appendChild(card);
  });
}

/** Wire up the Diagnostics (Logs) modal. */
export function initLogsModal(): void {
  sendDiagnosticsInput.checked = isServerDiagnosticsEnabled();
  sendDiagnosticsInput.addEventListener('change', () => {
    setServerDiagnosticsEnabled(sendDiagnosticsInput.checked);
    renderLogsUI();
  });

  logsBtn.addEventListener('click', () => {
    logsModal.style.display = 'flex';
    renderLogsUI();
  });

  closeLogsBtn.addEventListener('click', () => {
    logsModal.style.display = 'none';
  });

  logsModal.addEventListener('click', (e) => {
    if (e.target === logsModal) logsModal.style.display = 'none';
  });

  clearLogsBtn.addEventListener('click', () => {
    clearLogs();
    renderLogsUI();
  });

  copyLogsBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportLogsJson());
      copyLogsBtn.textContent = 'Copied';
      setTimeout(() => {
        copyLogsBtn.textContent = 'Copy JSON';
      }, 1500);
    } catch {
      alert('Clipboard access denied. Use Download instead.');
    }
  });

  downloadLogsBtn.addEventListener('click', () => {
    const blob = new Blob([exportLogsJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clipjoin-logs-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  subscribeLogs(renderLogsUI);
  renderLogsUI();
}
