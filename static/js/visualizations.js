/**
 * Kitchen Mate v2 — Unified Interactive Visualization System
 * Provides charts, KPI widgets, gauges, heatmaps, sparklines, and status tables.
 */

(function (window) {
  'use strict';

  const chartInstances = new Map();

  function isDarkMode() {
    return (
      document.documentElement.getAttribute('data-theme') === 'dark' ||
      document.documentElement.classList.contains('dark') ||
      document.body.classList.contains('dark')
    );
  }

  function getThemeColors() {
    const dark = isDarkMode();
    return {
      textColor: dark ? '#F4F5F6' : '#111413',
      mutedColor: dark ? '#949CA4' : '#525B56',
      gridColor: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(17, 20, 19, 0.07)',
      tooltipBg: dark ? 'rgba(18, 21, 24, 0.96)' : 'rgba(255, 255, 255, 0.98)',
      tooltipBorder: dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(17, 20, 19, 0.12)',
      tooltipText: dark ? '#F4F5F6' : '#111413',
      cardBg: dark ? '#121518' : '#FFFFFF'
    };
  }

  const PALETTE = {
    positive: '#0D6E5B', // Verdigris
    positiveLight: '#14B8A6',
    warning: '#D97706',  // Amber
    warningLight: '#FBBF24',
    urgent: '#DC2626',   // Crimson
    urgentLight: '#F87171',
    insight: '#0369A1',  // Cobalt Slate
    insightLight: '#38BDF8',
    teal: '#0D9488',
    tealLight: '#2DD4BF',
    categories: {
      Dairy: '#38BDF8',
      Produce: '#10B981',
      Bakery: '#D97706',
      Pantry: '#8B5CF6',
      Snacks: '#FB923C',
      Beverages: '#0D9488',
      Spices: '#F43F5E',
      Frozen: '#60A5FA',
      General: '#7A8C81'
    }
  };

  function getCategoryColor(cat) {
    if (!cat) return PALETTE.categories.General;
    const clean = cat.trim();
    for (const [key, color] of Object.entries(PALETTE.categories)) {
      if (clean.toLowerCase().includes(key.toLowerCase())) return color;
    }
    return PALETTE.categories.General;
  }

  function destroyExistingChart(canvasId) {
    if (chartInstances.has(canvasId)) {
      try {
        chartInstances.get(canvasId).destroy();
      } catch (e) {
        console.warn('Error destroying chart', canvasId, e);
      }
      chartInstances.delete(canvasId);
    }
  }

  const KMVisuals = {
    PALETTE,
    isDarkMode,
    getCategoryColor,

    destroyChart: destroyExistingChart,

    /**
     * Create or update a Donut Chart with Center Stat Plugin and Rounded Slices
     */
    createDonutChart(canvasOrId, options = {}) {
      if (typeof Chart === 'undefined') {
        console.warn('Chart.js not loaded');
        return null;
      }
      const canvas = typeof canvasOrId === 'string' ? document.getElementById(canvasOrId) : canvasOrId;
      if (!canvas) return null;
      const id = canvas.id || `km-donut-${Math.random().toString(36).substring(2, 9)}`;
      destroyExistingChart(id);

      const theme = getThemeColors();
      const labels = options.labels || [];
      const data = options.data || [];
      const colors = options.colors || labels.map(l => getCategoryColor(l));

      if (!data.length || data.every(v => v === 0)) {
        canvas.parentElement.innerHTML = `
          <div class="km-chart-empty">
            <span class="km-chart-empty-icon">
              <svg class="w-8 h-8 text-[var(--km-text-muted)] opacity-50" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 10 10h-10z"/>
              </svg>
            </span>
            <span class="km-chart-empty-text">No active data to display</span>
          </div>`;
        return null;
      }

      // Center stat doughnut plugin
      const centerPlugin = {
        id: `centerStat_${id}`,
        beforeDraw(ch) {
          const { ctx, chartArea } = ch;
          if (!chartArea) return;
          ctx.save();
          const centerX = (chartArea.left + chartArea.right) / 2;
          const centerY = (chartArea.top + chartArea.bottom) / 2;
          const total = (ch.data.datasets[0]?.data || []).reduce((a, b) => a + (Number(b) || 0), 0);

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          // Big total number
          ctx.font = '700 24px "Fraunces", "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = theme.textColor;
          ctx.fillText(total, centerX, centerY - 8);

          // Subtext label
          ctx.font = '600 11px "Plus Jakarta Sans", -apple-system, sans-serif';
          ctx.fillStyle = theme.mutedColor;
          ctx.fillText(options.centerLabel || 'Items', centerX, centerY + 14);

          ctx.restore();
        }
      };

      const chart = new Chart(canvas, {
        type: 'doughnut',
        plugins: [centerPlugin],
        data: {
          labels: labels,
          datasets: [{
            data: data,
            backgroundColor: colors,
            borderColor: theme.cardBg,
            borderWidth: 2,
            spacing: 3,
            borderRadius: 6,
            hoverOffset: 8
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: options.cutout || '72%',
          plugins: {
            legend: {
              position: options.legendPosition || 'bottom',
              labels: {
                color: theme.textColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: 600 },
                boxWidth: 12,
                boxHeight: 12,
                borderRadius: 4,
                padding: 12
              }
            },
            tooltip: {
              backgroundColor: theme.tooltipBg,
              titleColor: theme.tooltipText,
              bodyColor: theme.tooltipText,
              borderColor: theme.tooltipBorder,
              borderWidth: 1,
              cornerRadius: 12,
              padding: 10,
              boxPadding: 4,
              callbacks: {
                label: function (ctx) {
                  const val = ctx.parsed || 0;
                  const total = ctx.dataset.data.reduce((a, b) => a + b, 0);
                  const pct = total > 0 ? Math.round((val / total) * 100) : 0;
                  const unit = options.unit ? ` ${options.unit}` : '';
                  return ` ${ctx.label}: ${val}${unit} (${pct}%)`;
                }
              }
            }
          },
          animation: {
            duration: 800,
            easing: 'easeOutQuart'
          }
        }
      });

      chartInstances.set(id, chart);
      return chart;
    },

    /**
     * Create or update a Bar Chart (supports stacked, horizontal)
     */
    createBarChart(canvasOrId, options = {}) {
      if (typeof Chart === 'undefined') return null;
      const canvas = typeof canvasOrId === 'string' ? document.getElementById(canvasOrId) : canvasOrId;
      if (!canvas) return null;
      const id = canvas.id || `km-bar-${Math.random().toString(36).substring(2, 9)}`;
      destroyExistingChart(id);

      const theme = getThemeColors();
      const labels = options.labels || [];
      const datasets = options.datasets || [{
        label: options.datasetLabel || 'Value',
        data: options.data || [],
        backgroundColor: options.colors || PALETTE.insight
      }];

      const isHorizontal = !!options.horizontal;
      const isStacked = !!options.stacked;

      const chart = new Chart(canvas, {
        type: 'bar',
        data: {
          labels: labels,
          datasets: datasets.map(ds => ({
            ...ds,
            borderRadius: options.borderRadius !== undefined ? options.borderRadius : 8,
            borderSkipped: false
          }))
        },
        options: {
          indexAxis: isHorizontal ? 'y' : 'x',
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: {
              stacked: isStacked,
              grid: { color: theme.gridColor, drawBorder: false, borderDash: [4, 4] },
              ticks: { color: theme.mutedColor, font: { family: '"Plus Jakarta Sans", sans-serif', size: 10, weight: 500 } }
            },
            y: {
              stacked: isStacked,
              grid: { color: theme.gridColor, drawBorder: false, borderDash: [4, 4] },
              ticks: {
                color: theme.mutedColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 10, weight: 500 },
                callback: function (val) {
                  if (options.yPrefix) return `${options.yPrefix}${val}`;
                  if (options.ySuffix) return `${val}${options.ySuffix}`;
                  return val;
                }
              }
            }
          },
          plugins: {
            legend: {
              display: datasets.length > 1,
              position: 'top',
              labels: {
                color: theme.textColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: 600 },
                boxWidth: 12,
                boxHeight: 12,
                borderRadius: 4
              }
            },
            tooltip: {
              backgroundColor: theme.tooltipBg,
              titleColor: theme.tooltipText,
              bodyColor: theme.tooltipText,
              borderColor: theme.tooltipBorder,
              borderWidth: 1,
              cornerRadius: 12,
              padding: 10,
              boxPadding: 4
            }
          },
          animation: {
            duration: 800,
            easing: 'easeOutQuart'
          }
        }
      });

      chartInstances.set(id, chart);
      return chart;
    },

    /**
     * Create or update a Line / Area Chart
     */
    createLineChart(canvasOrId, options = {}) {
      if (typeof Chart === 'undefined') return null;
      const canvas = typeof canvasOrId === 'string' ? document.getElementById(canvasOrId) : canvasOrId;
      if (!canvas) return null;
      const id = canvas.id || `km-line-${Math.random().toString(36).substring(2, 9)}`;
      destroyExistingChart(id);

      const theme = getThemeColors();
      const labels = options.labels || [];
      const datasets = options.datasets || [];

      const chart = new Chart(canvas, {
        type: 'line',
        data: {
          labels: labels,
          datasets: datasets.map(ds => ({
            ...ds,
            tension: ds.tension !== undefined ? ds.tension : 0.35,
            pointRadius: ds.pointRadius !== undefined ? ds.pointRadius : 3,
            pointHoverRadius: 6,
            borderWidth: ds.borderWidth || 2.5
          }))
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: {
            intersect: false,
            mode: 'index'
          },
          scales: {
            x: {
              grid: { color: theme.gridColor, drawBorder: false },
              ticks: { color: theme.mutedColor, font: { family: '"Plus Jakarta Sans", sans-serif', size: 10 } }
            },
            y: {
              grid: { color: theme.gridColor, drawBorder: false },
              ticks: {
                color: theme.mutedColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 10 },
                callback: function (val) {
                  if (options.yPrefix) return `${options.yPrefix}${val}`;
                  return val;
                }
              }
            }
          },
          plugins: {
            legend: {
              display: datasets.length > 1,
              position: 'top',
              labels: {
                color: theme.textColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: 600 },
                boxWidth: 12,
                boxHeight: 12
              }
            },
            tooltip: {
              backgroundColor: theme.tooltipBg,
              titleColor: theme.tooltipText,
              bodyColor: theme.tooltipText,
              borderColor: theme.tooltipBorder,
              borderWidth: 1,
              cornerRadius: 12,
              padding: 10
            }
          },
          animation: {
            duration: 800,
            easing: 'easeOutQuart'
          }
        }
      });

      chartInstances.set(id, chart);
      return chart;
    },

    /**
     * Render a Progress Meter / Gauge Bar
     */
    renderGauge(containerOrId, options = {}) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container) return;

      const value = Math.max(0, Number(options.value) || 0);
      const max = Math.max(1, Number(options.max) || 100);
      const pct = Math.min(100, Math.round((value / max) * 100));
      const colorClass = options.colorClass || (pct >= 85 ? 'km-gauge-fill-urgent' : (pct >= 60 ? 'km-gauge-fill-warning' : 'km-gauge-fill-positive'));
      const label = options.label || 'Progress';
      const statusText = options.statusText || `${value} / ${max}`;

      container.innerHTML = `
        <div class="km-gauge-container">
          <div class="km-gauge-header">
            <span class="text-[var(--km-text-muted)] font-semibold">${label}</span>
            <span class="font-bold font-mono tabular-nums text-[var(--km-text)]">${statusText} (${pct}%)</span>
          </div>
          <div class="km-gauge-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
            <div class="km-gauge-fill ${colorClass}" style="width: ${pct}%"></div>
          </div>
          ${options.subtext ? `<div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">${options.subtext}</div>` : ''}
        </div>
      `;
    },

    /**
     * Render a Circular Ring Progress Gauge
     */
    renderRingGauge(containerOrId, options = {}) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container) return;

      const value = Math.max(0, Number(options.value) || 0);
      const max = Math.max(1, Number(options.max) || 100);
      const pct = Math.min(100, Math.round((value / max) * 100));
      const strokeColor = options.color || (pct >= 85 ? PALETTE.positive : (pct >= 50 ? PALETTE.warning : PALETTE.urgent));

      const radius = 32;
      const circumference = 2 * Math.PI * radius;
      const strokeDashoffset = circumference - (pct / 100) * circumference;

      container.innerHTML = `
        <div class="km-ring-wrap" title="${options.label || ''}: ${pct}%">
          <svg class="km-ring-svg" viewBox="0 0 80 80">
            <circle class="km-ring-bg" cx="40" cy="40" r="${radius}"></circle>
            <circle class="km-ring-bar" cx="40" cy="40" r="${radius}"
                    style="stroke: ${strokeColor}; stroke-dasharray: ${circumference}; stroke-dashoffset: ${strokeDashoffset};"></circle>
          </svg>
          <div class="km-ring-center-text">${pct}%</div>
        </div>
      `;
    },

    /**
     * Render an inline SVG sparkline
     */
    renderSparkline(containerOrId, values = [], color = PALETTE.positive) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container || !values.length) return;

      const width = 80;
      const height = 24;
      const min = Math.min(...values);
      const max = Math.max(...values);
      const range = max - min || 1;

      const points = values.map((val, idx) => {
        const x = (idx / (values.length - 1)) * (width - 4) + 2;
        const y = height - 3 - ((val - min) / range) * (height - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');

      container.innerHTML = `
        <span class="km-sparkline-wrap">
          <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
            <polyline fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${points}" />
          </svg>
        </span>
      `;
    },

    /**
     * Render an interactive Timeline
     */
    renderTimeline(containerOrId, events = []) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container) return;

      if (!events || events.length === 0) {
        container.innerHTML = `
          <div class="text-xs text-[var(--km-text-muted)] italic p-3 text-center">No recent activity recorded yet.</div>`;
        return;
      }

      const html = events.map(evt => {
        const dotClass = evt.type === 'positive' ? 'km-timeline-dot-positive' :
          evt.type === 'urgent' ? 'km-timeline-dot-urgent' :
            evt.type === 'warning' ? 'km-timeline-dot-warning' : 'km-timeline-dot-insight';

        return `
          <div class="km-timeline-item">
            <div class="km-timeline-dot ${dotClass}"></div>
            <div class="km-timeline-content font-medium">
              <span class="font-bold text-[var(--km-text)]">${evt.title || ''}</span>
              ${evt.description ? `<p class="text-xs text-[var(--km-text-muted)] mt-0.5">${evt.description}</p>` : ''}
            </div>
            <div class="km-timeline-time">${evt.time || ''}</div>
          </div>
        `;
      }).join('');

      container.innerHTML = `<div class="km-timeline">${html}</div>`;
    },

    /**
     * Render a GitHub-style Activity Heatmap (Last 28-35 days)
     */
    renderCalendarHeatmap(containerOrId, dayCounts = {}, options = {}) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container) return;

      const totalDays = options.days || 28;
      const today = new Date();
      const cells = [];

      for (let i = totalDays - 1; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const iso = d.toISOString().split('T')[0];
        const count = dayCounts[iso] || 0;

        let levelClass = 'km-heatmap-l0';
        if (count >= 4) levelClass = 'km-heatmap-l4';
        else if (count === 3) levelClass = 'km-heatmap-l3';
        else if (count === 2) levelClass = 'km-heatmap-l2';
        else if (count === 1) levelClass = 'km-heatmap-l1';

        const label = `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: ${count} kitchen events`;
        cells.push(`<div class="km-heatmap-cell ${levelClass}" title="${label}" data-date="${iso}"></div>`);
      }

      container.innerHTML = `
        <div class="km-heatmap-wrap">
          <div class="flex items-center justify-between text-xs text-[var(--km-text-muted)] mb-1">
            <span class="font-semibold">${options.title || 'Kitchen Activity Log'}</span>
            <div class="flex items-center gap-1 text-[10px]">
              <span>Less</span>
              <span class="inline-block w-2.5 h-2.5 rounded-xs km-heatmap-l0"></span>
              <span class="inline-block w-2.5 h-2.5 rounded-xs km-heatmap-l1"></span>
              <span class="inline-block w-2.5 h-2.5 rounded-xs km-heatmap-l2"></span>
              <span class="inline-block w-2.5 h-2.5 rounded-xs km-heatmap-l3"></span>
              <span class="inline-block w-2.5 h-2.5 rounded-xs km-heatmap-l4"></span>
              <span>More</span>
            </div>
          </div>
          <div class="km-heatmap-grid">${cells.join('')}</div>
        </div>
      `;
    },

    /**
     * Render an accessible interactive data table
     */
    renderStatusTable(containerOrId, options = {}) {
      const container = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!container) return;

      const columns = options.columns || [];
      const rows = options.rows || [];

      if (!rows.length) {
        container.innerHTML = `
          <div class="p-6 text-center text-xs text-[var(--km-text-muted)] italic bg-[var(--km-surface-2)]/60 rounded-2xl border border-[var(--km-border)]">
            ${options.emptyMessage || 'No records found.'}
          </div>`;
        return;
      }

      const thead = columns.map(col => `<th>${col.header}</th>`).join('');
      const tbody = rows.map(row => {
        const tds = columns.map(col => {
          const val = typeof col.render === 'function' ? col.render(row) : (row[col.key] !== undefined ? row[col.key] : '');
          return `<td>${val}</td>`;
        }).join('');
        return `<tr>${tds}</tr>`;
      }).join('');

      container.innerHTML = `
        <div class="km-table-wrap">
          <table class="km-table">
            <thead><tr>${thead}</tr></thead>
            <tbody>${tbody}</tbody>
          </table>
        </div>
      `;
    }
  };

  // Re-render active charts when theme toggles
  window.addEventListener('km:theme-change', () => {
    // Force redraw on all chart instances
    chartInstances.forEach((chart) => {
      const theme = getThemeColors();
      if (chart.options.scales) {
        if (chart.options.scales.x) {
          chart.options.scales.x.grid.color = theme.gridColor;
          chart.options.scales.x.ticks.color = theme.mutedColor;
        }
        if (chart.options.scales.y) {
          chart.options.scales.y.grid.color = theme.gridColor;
          chart.options.scales.y.ticks.color = theme.mutedColor;
        }
      }
      if (chart.options.plugins && chart.options.plugins.legend) {
        chart.options.plugins.legend.labels.color = theme.textColor;
      }
      chart.update('none');
    });
  });

  // Watch for theme changes via MutationObserver
  const observer = new MutationObserver(() => {
    window.dispatchEvent(new CustomEvent('km:theme-change'));
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });

  window.KMVisuals = KMVisuals;

})(window);
