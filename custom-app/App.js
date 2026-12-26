// Spiceify Stats — root component + entry point (concatenated last)

function StatsApp() {
  const [data, setData] = useState(() => ssLoadState());
  const [tab, setTab] = useState("overview");
  const [year, setYear] = useState("all");
  const [copied, setCopied] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  const [message, setMessage] = useState("");
  const fileRef = useRef(null);

  // Live updates from the background listener extension (custom window event)
  // plus a slow polling fallback.
  useEffect(() => {
    const refresh = () => {
      const next = ssLoadState();
      setData((prev) =>
        next.updatedAt === prev.updatedAt && next.createdAt === prev.createdAt ? prev : next
      );
    };
    window.addEventListener(SS_EVT_UPDATED, refresh);
    const timer = setInterval(refresh, 5000);
    return () => {
      window.removeEventListener(SS_EVT_UPDATED, refresh);
      clearInterval(timer);
    };
  }, []);

  const yearKeys = useMemo(
    () =>
      Object.keys(data.years || {})
        .filter((y) => Number(data.years[y] && data.years[y].plays) > 0)
        .sort()
        .reverse(),
    [data]
  );

  const activeYear = year === "all" || (data.years && data.years[year]) ? year : "all";
  const view = useMemo(() => ssComputeView(data, activeYear), [data, activeYear]);
  const personality = useMemo(() => ssPersonality(view), [view]);
  const yearLabel = activeYear === "all" ? "All time" : activeYear;

  const extActive = (() => {
    try {
      if (window.__spiceifyStatsActive === true) return true;
      const cfg = Spicetify.Config;
      return !!(cfg && Array.isArray(cfg.extensions) && cfg.extensions.some((e) => String(e).includes("spiceify-stats")));
    } catch (e) {
      return false;
    }
  })();

  const play = (uri) => {
    try {
      const p = Spicetify.Player && Spicetify.Player.playUri && Spicetify.Player.playUri(uri);
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (e) {
      /* playback isn't critical to the dashboard */
    }
  };

  const writeState = (next) => {
    next.updatedAt = Date.now();
    ssWriteRaw(JSON.stringify(next));
    setData(next);
    try {
      window.dispatchEvent(new CustomEvent(SS_EVT_RELOAD));
    } catch (e) {
      /* ignore */
    }
  };

  const onCopy = () => {
    ssCopyText(ssWrappedText(view, yearLabel, personality)).then((ok) => {
      setCopied(!!ok);
      if (ok) setTimeout(() => setCopied(false), 2200);
    });
  };

  const onExport = () => {
    try {
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "spiceify-stats-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Backup exported (" + (blob.size / 1024).toFixed(1) + " KB).");
    } catch (e) {
      setMessage("Export failed: " + (e && e.message ? e.message : e));
    }
  };

  const onImportClick = () => {
    if (fileRef.current) fileRef.current.click();
  };

  const onFileChange = (e) => {
    const file = e.target && e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(String(reader.result));
        if (!raw || typeof raw !== "object" || (!raw.tracks && !raw.totals)) {
          throw new Error("This file doesn't look like a Spiceify Stats export.");
        }
        const next = ssNormalize(raw);
        writeState(next);
        setYear("all");
        setMessage("Stats imported successfully.");
      } catch (err) {
        setMessage("Import failed: " + (err && err.message ? err.message : err));
      }
    };
    reader.onerror = () => setMessage("Import failed: could not read the file.");
    reader.readAsText(file);
    if (fileRef.current) fileRef.current.value = "";
  };

  const onReset = () => {
    const next = ssFreshState();
    next.createdAt = Date.now();
    writeState(next);
    setResetArmed(false);
    setYear("all");
    setMessage("All listening stats were cleared.");
  };

  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "songs", label: "Songs" },
    { id: "albums", label: "Albums" },
    { id: "artists", label: "Artists" },
    { id: "data", label: "Data" }
  ];

  return h(
    "div",
    { className: "spiceify-stats" },
    h(
      "header",
      { className: "ss-header" },
      h(
        "div",
        { className: "ss-title-wrap" },
        h("div", { className: "ss-eyebrow" }, "Spiceify Stats"),
        h("h1", { className: "ss-title" }, "Your listening, by the numbers"),
        h("p", { className: "ss-subtitle" }, "Spotify Wrapped-style statistics, counted live on this device.")
      ),
      h(
        "div",
        { className: "ss-header-tools" },
        h(
          "label",
          { className: "ss-year-label" },
          h("span", null, "Period"),
          h(
            "select",
            {
              className: "ss-select",
              value: activeYear,
              onChange: (e) => setYear(e.target.value),
              "aria-label": "Select period"
            },
            h("option", { value: "all" }, "All time"),
            yearKeys.map((y) => h("option", { key: y, value: y }, y))
          )
        )
      )
    ),
    !extActive
      ? h(
          "div",
          { className: "ss-banner ss-banner-warn" },
          "The Spiceify Stats listener extension isn't active. Enable it with ",
          h("code", null, "spicetify config extensions spiceify-stats.js && spicetify apply"),
          " and restart Spotify to count new plays. Existing stats are still shown below."
        )
      : null,
    h(
      "nav",
      { className: "ss-tabs", "aria-label": "Spiceify Stats sections" },
      tabs.map((t) =>
        h(
          "button",
          {
            key: t.id,
            type: "button",
            className: "ss-tab" + (tab === t.id ? " is-active" : ""),
            "aria-pressed": tab === t.id,
            onClick: () => setTab(t.id)
          },
          t.label
        )
      )
    ),
    tab === "overview"
      ? h(OverviewTab, {
          view,
          state: data,
          personality,
          onCopy,
          copied,
          play,
          extActive
        })
      : null,
    tab === "songs" ? h(SongsTab, { view, play }) : null,
    tab === "albums" ? h(AlbumsTab, { view, play }) : null,
    tab === "artists" ? h(ArtistsTab, { view, play }) : null,
    tab === "data"
      ? h(DataTab, {
          data,
          extActive,
          onExport,
          onImportClick,
          onReset,
          resetArmed,
          setResetArmed,
          message,
          fileInputRef: fileRef,
          onFileChange
        })
      : null,
    h("footer", { className: "ss-footer" }, "Spiceify Stats v" + SS_APP_VERSION + " • local-only listening stats for Spotify + Spicetify")
  );
}

// Spicetify custom apps mount the element returned by render().
function render() {
  return h(StatsApp);
}
