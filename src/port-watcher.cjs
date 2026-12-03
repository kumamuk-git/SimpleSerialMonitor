function watchPortAdditions(listPorts, onAdded, onError, interval = 1000) {
  let previous;
  let stopped = false;
  let timer;

  async function scan() {
    try {
      const ports = await listPorts();
      if (stopped) return;
      const current = new Set(ports.map(({ path }) => path));
      const added = previous ? ports.filter(({ path }) => !previous.has(path)) : [];
      previous = current;
      if (added.length) onAdded(added);
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      if (!stopped) timer = setTimeout(scan, interval);
    }
  }

  void scan();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = { watchPortAdditions };
