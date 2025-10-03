/***********************
 * Utilities
 ***********************/
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const el = (sel) => document.querySelector(sel);
const els = (sel) => Array.from(document.querySelectorAll(sel));
const sanitize = (s) =>
  String(s ?? "")
    .replace(/[<>]/g, (m) => ({ "<": "&lt;", ">": "&gt;" }[m]));

/***********************
 * Tooltip
 ***********************/
const Tooltip = (() => {
  const tip = el('#tooltip');
  const content = tip?.querySelector('.tooltip-content');
  let visible = false;

  function show(html, x, y) {
    if (!tip || !content) return;
    content.innerHTML = html;
    tip.classList.remove('hidden');
    tip.style.left = `${x + 12}px`;
    tip.style.top = `${y + 12}px`;
    visible = true;
  }
  function move(x, y) {
    if (!visible || !tip) return;
    tip.style.left = `${x + 12}px`;
    tip.style.top = `${y + 12}px`;
  }
  function hide() {
    if (!tip) return;
    tip.classList.add('hidden');
    visible = false;
  }
  return { show, move, hide };
})();

/***********************
 * Sample Queries
 ***********************/
const sampleQueries = [
  { name: "Simple SELECT", query: "SELECT name, age FROM users WHERE age > 25" },
  { name: "JOIN Query", query: "SELECT u.name, p.title FROM users u JOIN posts p ON u.id = p.user_id WHERE u.active = 1" },
  { name: "Complex with Subquery", query: "SELECT department, AVG(salary) FROM (SELECT * FROM employees WHERE hire_date > '2020-01-01') e GROUP BY department" },
  { name: "Multiple JOINs", query: "SELECT c.name, o.order_date, p.product_name FROM dbo.customers c JOIN orders o ON c.id = o.customer_id LEFT JOIN order_items oi ON o.id = oi.order_id JOIN [Products] p ON oi.product_id = p.id" },
  { name: "CTE + Window Functions", query: "WITH sales_summary AS (SELECT customer_id, SUM(amount) as total_sales FROM orders GROUP BY customer_id), ranked AS (SELECT customer_id, RANK() OVER (ORDER BY total_sales DESC) as rnk FROM sales_summary) SELECT c.name, s.total_sales, r.rnk FROM customers c JOIN sales_summary s ON c.id = s.customer_id JOIN ranked r ON r.customer_id = c.id WHERE r.rnk <= 10 ORDER BY s.total_sales DESC" },
  { name: "Set Operations", query: "SELECT id, name FROM customers UNION SELECT id, name FROM prospects EXCEPT SELECT id, name FROM blacklist" },
  { name: "CROSS JOIN + LIMIT", query: "SELECT a.id, b.id FROM tableA a CROSS JOIN tableB b ORDER BY a.id LIMIT 10 OFFSET 5" }
];

/***********************
 * SQL Parser (lightweight/defensive)
 ***********************/
class SQLParser {
  constructor(query) {
    this.query = query.trim();
    this.upper = this.query.toUpperCase();
    this.parsed = this.parse();
  }

  parse() {
    const result = {
      type: this.detectQueryType(),
      tables: this.extractTables(),
      joins: this.extractJoins(),
      conditions: this.extractConditions(),
      operations: this.extractOperations(),
      columns: this.extractColumns(),
      ctes: this.extractCTEs(),
      subqueries: this.extractSubqueries(),
      setOps: this.extractSetOps(),
      limit: this.extractLimit(),
      distinct: /\bSELECT\s+DISTINCT\b/i.test(this.query)
    };
    return result;
  }

  detectQueryType() {
    if (/\bINSERT\b/i.test(this.upper)) return "INSERT";
    if (/\bUPDATE\b/i.test(this.upper)) return "UPDATE";
    if (/\bDELETE\b/i.test(this.upper)) return "DELETE";
    if (/\bSELECT\b/i.test(this.upper)) return "SELECT";
    return "UNKNOWN";
  }

  // --- CTEs ---
  extractCTEs() {
    // Matches: WITH cte AS (...), cte2 AS (...) SELECT ...
    const ctes = [];
    const cteBlock = this.query.match(/WITH\s+([\s\S]+?)\s+SELECT/i);
    if (cteBlock) {
      // split on "),", but keep inner parentheses intact enough for simple cases
      const parts = cteBlock[1].split(/\)\s*,/).map(p => p.trim());
      parts.forEach((part, i) => {
        const m = part.match(/([A-Za-z0-9_]+)\s+AS\s*\(([\s\S]+)\)?/i);
        if (m) ctes.push({ name: m[1], query: m[2].trim() });
      });
    }
    return ctes;
  }

  // --- Subqueries ---
  extractSubqueries() {
    const subs = [];
    const regex = /\((\s*SELECT[\s\S]+?)\)/gi;
    let m;
    while ((m = regex.exec(this.query)) !== null) {
      subs.push({ query: m[1].trim() });
    }
    return subs;
  }

  // Normalize identifiers: strip quotes/brackets
  _cleanIdent(id) {
    if (!id) return id;
    let s = id.trim();
    if ((s.startsWith('[') && s.endsWith(']')) ||
        (s.startsWith('`') && s.endsWith('`')) ||
        (s.startsWith('"') && s.endsWith('"'))) {
      s = s.slice(1, -1);
    }
    return s;
  }

  // --- Tables (FROM ...) ---
  extractTables() {
    const tables = [];
    const regex = /\bFROM\b\s+([\s\S]+?)(\bWHERE\b|\bJOIN\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bUNION\b|\bINTERSECT\b|\bEXCEPT\b|$)/i;
    const match = this.query.match(regex);
    if (match) {
      // split by commas that are outside parentheses
      const parts = splitTopLevel(match[1], ',');
      parts.forEach(p => {
        // supports schema.table, alias (with or without AS)
        const t = p.trim().match(/([A-Za-z0-9_\.\[\]`"]+)(?:\s+(?:AS\s+)?([A-Za-z0-9_\[\]`"]+))?/i);
        if (t) {
          const name = this._cleanIdent(t[1]);
          const alias = this._cleanIdent(t[2] || name.split('.').slice(-1)[0]);
          tables.push({ name, alias });
        }
      });
    }
    return tables;
  }

  // --- Joins (INNER/LEFT/RIGHT/FULL/CROSS) ---
  extractJoins() {
    const joins = [];
    // Allow optional ON (for CROSS JOIN), capture until next JOIN/WHERE/GROUP/ORDER/LIMIT/END
    const regex = /\b(INNER|LEFT|RIGHT|FULL|CROSS)?\s+JOIN\s+([A-Za-z0-9_\.\[\]`"]+)(?:\s+(?:AS\s+)?([A-Za-z0-9_\[\]`"]+))?(?:\s+ON\s+([\s\S]+?))?(?=(\bJOIN\b|\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|$))/gi;
    let m;
    while ((m = regex.exec(this.query)) !== null) {
      const typeRaw = (m[1] || 'JOIN').toUpperCase();
      const type = (typeRaw === 'INNER' ? 'INNER JOIN' :
                    typeRaw === 'LEFT'  ? 'LEFT JOIN'  :
                    typeRaw === 'RIGHT' ? 'RIGHT JOIN' :
                    typeRaw === 'FULL'  ? 'FULL JOIN'  :
                    typeRaw === 'CROSS' ? 'CROSS JOIN' : 'JOIN');
      const table = this._cleanIdent(m[2]);
      const alias = this._cleanIdent(m[3] || table.split('.').slice(-1)[0]);
      const condition = (m[4] || '').trim().replace(/\s+/g, ' ');
      joins.push({ type, table, alias, condition });
    }
    return joins;
  }

  // --- Conditions (WHERE/HAVING) ---
  extractConditions() {
    const conds = [];
    const w = this.query.match(/\bWHERE\b\s+([\s\S]+?)(\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|$)/i);
    if (w) conds.push({ type: "WHERE", expression: w[1].trim() });
    const h = this.query.match(/\bHAVING\b\s+([\s\S]+?)(\bORDER\b|\bLIMIT\b|$)/i);
    if (h) conds.push({ type: "HAVING", expression: h[1].trim() });
    return conds;
  }

  // --- Operations (GROUP BY, ORDER BY) ---
  extractOperations() {
    const ops = [];
    const g = this.query.match(/\bGROUP\s+BY\b\s+([\s\S]+?)(\bHAVING\b|\bORDER\b|\bLIMIT\b|$)/i);
    if (g) ops.push({ type: "GROUP BY", expression: g[1].trim() });
    const o = this.query.match(/\bORDER\s+BY\b\s+([\s\S]+?)(\bLIMIT\b|$)/i);
    if (o) ops.push({ type: "ORDER BY", expression: o[1].trim() });
    // TOP N (SQL Server) -> treat as operation (we still keep columns intact)
    const top = this.query.match(/\bSELECT\s+TOP\s+(\d+)/i);
    if (top) ops.push({ type: "TOP", expression: top[1] });
    return ops;
  }

  // --- Columns ---
  extractColumns() {
    const cols = [];
    const m = this.query.match(/\bSELECT\b\s+([\s\S]+?)\s+\bFROM\b/i);
    if (m) {
      // split by commas at top-level
      splitTopLevel(m[1], ',').forEach(c => {
        cols.push({ expression: c.trim() });
      });
    }
    return cols;
  }

  // --- Set Ops ---
  extractSetOps() {
    const setOps = [];
    const regex = /\b(UNION|INTERSECT|EXCEPT)\b\s+(ALL|DISTINCT)?\s*\bSELECT\b/gi;
    let m;
    while ((m = regex.exec(this.query)) !== null) {
      setOps.push({ type: m[1].toUpperCase(), modifier: (m[2] || '').toUpperCase() });
    }
    return setOps;
  }

  // --- LIMIT/OFFSET ---
  extractLimit() {
    const m = this.query.match(/\bLIMIT\b\s+(\d+)(?:\s+OFFSET\s+(\d+))?/i);
    return m ? { limit: parseInt(m[1], 10), offset: m[2] ? parseInt(m[2], 10) : 0 } : null;
  }
}

/**
 * Split a string by a delimiter only at top-level (not inside parentheses).
 */
function splitTopLevel(str, delimiterChar = ',') {
  const res = [];
  let level = 0, current = '';
  let single = false, dbl = false, back = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = str[i-1];

    // handle quotes
    if (!back && ch === "'" && !dbl && !back) single = !single;
    if (!back && ch === '"' && !single) dbl = !dbl;
    if (!back && ch === '`' && !single && !dbl) back = !back;

    if (!single && !dbl && !back) {
      if (ch === '(') level++;
      if (ch === ')') level = Math.max(0, level - 1);
      if (ch === delimiterChar && level === 0) {
        res.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) res.push(current.trim());
  return res;
}

/***********************
 * Visualization: Structure
 ***********************/
class StructureDiagram {
  constructor(container, parsed) {
    this.container = container;
    this.parsed = parsed;
    this.scale = 1;
    this.minScale = 0.5;
    this.maxScale = 2.0;
  }

  clear() { this.container.innerHTML = ''; }

  resetZoom() {
    this.scale = 1;
    if (this.g) this.g.setAttribute('transform', `scale(${this.scale})`);
  }

  autoLayout() {
    // For now, re-render (layout is deterministic but this hook exists for future)
    this.render();
  }

  _size() {
    const w = this.container.clientWidth || 900;
    const h = this.container.clientHeight || 420;
    return { w, h };
  }

  _makeSVG() {
    const { w, h } = this._size();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('svg-root');
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);

    // defs marker
    const defs = document.createElementNS(svg.namespaceURI, 'defs');
    const marker = document.createElementNS(svg.namespaceURI, 'marker');
    marker.setAttribute('id', 'arrowhead');
    marker.setAttribute('markerWidth', '10');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('refX', '10');
    marker.setAttribute('refY', '3.5');
    marker.setAttribute('orient', 'auto');
    const arrow = document.createElementNS(svg.namespaceURI, 'polygon');
    arrow.setAttribute('points', '0 0, 10 3.5, 0 7');
    arrow.setAttribute('fill', '#95a5a6');
    marker.appendChild(arrow);
    defs.appendChild(marker);
    svg.appendChild(defs);

    // Zoom group
    this.g = document.createElementNS(svg.namespaceURI, 'g');
    this.g.setAttribute('transform', `scale(${this.scale})`);
    svg.appendChild(this.g);

    // mouse wheel zoom
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      this.scale = clamp(this.scale + delta, this.minScale, this.maxScale);
      this.g.setAttribute('transform', `scale(${this.scale})`);
    }, { passive: false });

    return svg;
  }

  _addNode(x, y, label, kind = 'source', width = 160, height = 44) {
    const ns = 'http://www.w3.org/2000/svg';
    const group = document.createElementNS(ns, 'g');

    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', x);
    rect.setAttribute('y', y);
    rect.setAttribute('width', width);
    rect.setAttribute('height', height);
    rect.classList.add('node-rect', kind);
    group.appendChild(rect);

    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', x + 10);
    text.setAttribute('y', y + 26);
    text.textContent = label.length > 36 ? label.slice(0, 33) + '…' : label;
    group.appendChild(text);

    // tooltip
    group.addEventListener('mousemove', (e) => {
      Tooltip.move(e.clientX, e.clientY);
    });
    group.addEventListener('mouseenter', (e) => {
      Tooltip.show(sanitize(label), e.clientX, e.clientY);
    });
    group.addEventListener('mouseleave', () => Tooltip.hide());

    this.g.appendChild(group);
    return { x, y, width, height, label };
  }

  _addEdge(from, to, label = '') {
    const ns = 'http://www.w3.org/2000/svg';
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;

    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', x1);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x2);
    line.setAttribute('y2', y2);
    line.classList.add('edge-line');
    this.g.appendChild(line);

    if (label) {
      // edge label
      const tx = (x1 + x2) / 2;
      const ty = (y1 + y2) / 2;
      const bg = document.createElementNS(ns, 'rect');
      const t = document.createElementNS(ns, 'text');

      const txt = label.length > 60 ? label.slice(0, 57) + '…' : label;
      t.textContent = txt;
      t.setAttribute('x', tx + 6);
      t.setAttribute('y', ty - 4);
      t.classList.add('edge-label-text');

      const approxWidth = txt.length * 6.3 + 12;
      const approxHeight = 18;

      bg.setAttribute('x', tx);
      bg.setAttribute('y', ty - 16);
      bg.setAttribute('width', approxWidth);
      bg.setAttribute('height', approxHeight);
      bg.setAttribute('rx', 4);
      bg.setAttribute('ry', 4);
      bg.classList.add('edge-label-bg');

      this.g.appendChild(bg);
      this.g.appendChild(t);
    }
  }

  render() {
    this.clear();
    if (!this.parsed) {
      this.container.innerHTML = `<div class="empty-state"><h4>No Query to Visualize</h4></div>`;
      return;
    }

    const svg = this._makeSVG();
    this.container.appendChild(svg);

    const colX = [20, 260, 520, 780]; // up to 4 columns if needed
    const rowGap = 64;

    const sources = [
      ...this.parsed.tables.map(t => ({ label: `TABLE: ${t.name} ${t.alias && t.alias !== t.name ? `(${t.alias})` : ''}`.trim(), kind:'source' })),
      ...this.parsed.ctes.map((c, i) => ({ label: `CTE: ${c.name}`, kind:'source' })),
      ...this.parsed.subqueries.map((s, i) => ({ label: `SUBQUERY ${i+1}`, kind:'source' }))
    ];

    const steps = [];
    if (this.parsed.joins.length) steps.push({ label: 'JOINS', kind: 'step' });
    const where = this.parsed.conditions.find(c => c.type === 'WHERE');
    if (where) steps.push({ label: `WHERE: ${where.expression}`, kind: 'step' });
    const group = this.parsed.operations.find(o => o.type === 'GROUP BY');
    if (group) steps.push({ label: `GROUP BY: ${group.expression}`, kind: 'step' });
    const having = this.parsed.conditions.find(c => c.type === 'HAVING');
    if (having) steps.push({ label: `HAVING: ${having.expression}`, kind: 'step' });

    // Outputs side (SELECT is logical output)
    const outputs = [];
    const columns = this.parsed.columns.map(c => c.expression).join(', ');
    outputs.push({ label: `SELECT: ${columns || '*'}`.slice(0, 200), kind: 'output' });
    const order = this.parsed.operations.find(o => o.type === 'ORDER BY');
    if (order) outputs.push({ label: `ORDER BY: ${order.expression}`, kind: 'output' });
    if (this.parsed.limit) outputs.push({ label: `LIMIT ${this.parsed.limit.limit}` + (this.parsed.limit.offset ? ` OFFSET ${this.parsed.limit.offset}` : ''), kind: 'output' });
    this.parsed.setOps.forEach((so, i) => outputs.push({ label: `${so.type}${so.modifier ? ' ' + so.modifier : ''}`, kind: 'output' }));

    // place nodes
    const nodesLeft = [];
    const nodesMid = [];
    const nodesRight = [];

    sources.forEach((s, i) => nodesLeft.push(this._addNode(colX[0], 20 + i*rowGap, s.label, 'source')));
    steps.forEach((s, i) => nodesMid.push(this._addNode(colX[1], 20 + i*rowGap, s.label, 'step')));
    outputs.forEach((s, i) => nodesRight.push(this._addNode(colX[2], 20 + i*rowGap, s.label, 'output')));

    // wire edges: sources -> first step or SELECT; then chain step -> step -> outputs
    if (nodesLeft.length && (nodesMid.length || nodesRight.length)) {
      const firstTarget = nodesMid[0] || nodesRight[0];
      nodesLeft.forEach(src => this._addEdge(src, firstTarget, ''));
    }
    for (let i = 0; i < nodesMid.length - 1; i++) {
      this._addEdge(nodesMid[i], nodesMid[i+1], '');
    }
    if (nodesMid.length && nodesRight.length) {
      this._addEdge(nodesMid[nodesMid.length - 1], nodesRight[0], '');
      for (let i = 0; i < nodesRight.length - 1; i++) {
        this._addEdge(nodesRight[i], nodesRight[i+1], '');
      }
    } else if (!nodesMid.length && nodesRight.length > 1) {
      for (let i = 0; i < nodesRight.length - 1; i++) {
        this._addEdge(nodesRight[i], nodesRight[i+1], '');
      }
    }

    // Optional: draw join edges with brief labels between table nodes and JOINS step
    if (this.parsed.joins.length && nodesMid.length) {
      const joinStep = nodesMid[0]; // "JOINS"
      nodesLeft.forEach(src => {
        this._addEdge(src, joinStep, '');
      });
    }
  }
}

/***********************
 * Visualization: Relationships (table graph)
 ***********************/
class RelationshipsDiagram {
  constructor(container, parsed) {
    this.container = container;
    this.parsed = parsed;
  }

  clear() { this.container.innerHTML = ''; }

  render() {
    this.clear();
    const tables = this.parsed?.tables || [];
    const joins = this.parsed?.joins || [];

    if (!tables.length) {
      this.container.innerHTML = `<div class="empty-state"><h4>No Relationships to Display</h4><p>Enter a query with JOINs to see table relationships.</p></div>`;
      return;
    }

    const { clientWidth: w = 900, clientHeight: h = 420 } = this.container;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.classList.add('svg-root');
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);

    // Layout nodes in a circle
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 70;
    const nodes = tables.map((t, i) => {
      const angle = (i / tables.length) * Math.PI * 2;
      const x = cx + R * Math.cos(angle) - 80;
      const y = cy + R * Math.sin(angle) - 22;
      return { x, y, width: 160, height: 44, label: `${t.alias} ← ${t.name}` };
    });

    // map alias->node index
    const aliasIndex = {};
    tables.forEach((t, i) => aliasIndex[(t.alias || t.name).toLowerCase()] = i);
    // ensure joined table aliases are in map (if joins introduce new tables)
    joins.forEach(j => {
      const key = (j.alias || j.table).toLowerCase();
      if (aliasIndex[key] == null) {
        const idx = nodes.push({ x: cx - 80, y: cy - 22, width: 160, height: 44, label: `${j.alias || j.table} ← ${j.table}` }) - 1;
        aliasIndex[key] = idx;
      }
    });

    // draw nodes
    nodes.forEach(n => {
      const group = document.createElementNS(ns, 'g');
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', n.x); r.setAttribute('y', n.y);
      r.setAttribute('width', n.width); r.setAttribute('height', n.height);
      r.classList.add('node-rect', 'source');
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', n.x + 10); t.setAttribute('y', n.y + 26);
      t.textContent = n.label.length > 36 ? n.label.slice(0,33) + '…' : n.label;

      group.appendChild(r); group.appendChild(t);
      group.addEventListener('mousemove', (e) => Tooltip.move(e.clientX, e.clientY));
      group.addEventListener('mouseenter', (e) => Tooltip.show(sanitize(n.label), e.clientX, e.clientY));
      group.addEventListener('mouseleave', () => Tooltip.hide());
      svg.appendChild(group);
    });

    // defs for edges
    const defs = document.createElementNS(ns, 'defs');
    const marker = document.createElementNS(ns, 'marker');
    marker.setAttribute('id', 'arrowhead');
    marker.setAttribute('markerWidth', '10');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('refX', '10');
    marker.setAttribute('refY', '3.5');
    marker.setAttribute('orient', 'auto');
    const arrow = document.createElementNS(ns, 'polygon');
    arrow.setAttribute('points', '0 0, 10 3.5, 0 7');
    arrow.setAttribute('fill', '#95a5a6');
    marker.appendChild(arrow);
    defs.appendChild(marker);
    svg.appendChild(defs);

    // edges for joins
    joins.forEach(j => {
      const toIdx = aliasIndex[(j.alias || j.table).toLowerCase()];
      // Heuristic: connect from first table (tables[0]) or try to parse left side of condition to find lhs alias
      let fromIdx = 0;
      const m = j.condition.match(/\b([A-Za-z0-9_]+)\./);
      if (m && aliasIndex[m[1].toLowerCase()] != null) {
        fromIdx = aliasIndex[m[1].toLowerCase()];
      }
      const a = nodes[fromIdx], b = nodes[toIdx];
      if (!a || !b) return;

      const x1 = a.x + a.width/2, y1 = a.y + a.height/2;
      const x2 = b.x + b.width/2, y2 = b.y + b.height/2;

      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', x1); line.setAttribute('y1', y1);
      line.setAttribute('x2', x2); line.setAttribute('y2', y2);
      line.classList.add('edge-line');
      svg.appendChild(line);

      const label = `${j.type}${j.condition ? `: ${j.condition}` : ''}`;
      const tx = (x1 + x2) / 2, ty = (y1 + y2) / 2;
      const bg = document.createElementNS(ns, 'rect');
      const tt = document.createElementNS(ns, 'text');
      const txt = label.length > 64 ? label.slice(0, 61) + '…' : label;

      tt.textContent = txt;
      tt.setAttribute('x', tx + 6); tt.setAttribute('y', ty - 4);
      tt.classList.add('edge-label-text');
      const approxWidth = txt.length * 6.3 + 12;

      bg.setAttribute('x', tx);
      bg.setAttribute('y', ty - 16);
      bg.setAttribute('width', approxWidth);
      bg.setAttribute('height', 18);
      bg.setAttribute('rx', 4); bg.setAttribute('ry', 4);
      bg.classList.add('edge-label-bg');
      svg.appendChild(bg); svg.appendChild(tt);
    });

    this.container.appendChild(svg);
  }
}

/***********************
 * Visualization: Execution Flow
 ***********************/
class ExecutionFlowVisualization {
  constructor(container, parsed) {
    this.container = container;
    this.parsed = parsed;
  }

  clear() { this.container.innerHTML = ''; }

  render() {
    this.clear();
    if (!this.parsed) {
      this.container.innerHTML = `<div class="empty-state"><h4>No Execution Flow to Show</h4></div>`;
      return;
    }

    const steps = [];
    // 0. CTEs
    this.parsed.ctes.forEach(c => steps.push({ title: `Build CTE: ${c.name}`, desc: c.query }));

    // Logical SELECT order heuristics:
    // FROM -> JOIN -> WHERE -> GROUP BY -> HAVING -> SELECT -> DISTINCT -> ORDER BY -> LIMIT/OFFSET -> Set Ops
    const tableList = this.parsed.tables.map(t => `${t.name}${t.alias && t.alias !== t.name ? ` (${t.alias})` : ''}`).join(', ');
    steps.push({ title: 'FROM', desc: tableList || '(none)' });

    if (this.parsed.joins.length) {
      this.parsed.joins.forEach(j => steps.push({
        title: j.type,
        desc: `${j.alias || j.table} ON ${j.condition || '(no condition for CROSS JOIN)'}`
      }));
    }

    const where = this.parsed.conditions.find(c => c.type === 'WHERE');
    if (where) steps.push({ title: 'WHERE', desc: where.expression });

    const group = this.parsed.operations.find(o => o.type === 'GROUP BY');
    if (group) steps.push({ title: 'GROUP BY', desc: group.expression });

    const having = this.parsed.conditions.find(c => c.type === 'HAVING');
    if (having) steps.push({ title: 'HAVING', desc: having.expression });

    const cols = this.parsed.columns.length ? this.parsed.columns.map(c => c.expression).join(', ') : '*';
    steps.push({ title: 'SELECT', desc: cols });

    if (this.parsed.distinct) steps.push({ title: 'DISTINCT', desc: 'Remove duplicate rows from the result set.' });

    const order = this.parsed.operations.find(o => o.type === 'ORDER BY');
    if (order) steps.push({ title: 'ORDER BY', desc: order.expression });

    if (this.parsed.limit) steps.push({ title: 'LIMIT/OFFSET', desc: `LIMIT ${this.parsed.limit.limit}${this.parsed.limit.offset ? `, OFFSET ${this.parsed.limit.offset}` : ''}` });

    this.parsed.setOps.forEach(so => steps.push({ title: so.type, desc: so.modifier || '' }));

    // render
    steps.forEach((s, i) => {
      const card = document.createElement('div');
      card.className = 'execution-step';
      card.innerHTML = `
        <div class="step-number">${i + 1}</div>
        <div class="step-content">
          <h4>${sanitize(s.title)}</h4>
          <div>${sanitize(s.desc)}</div>
        </div>`;
      this.container.appendChild(card);
    });
  }
}

/***********************
 * Visualization: Join Analysis
 ***********************/
class JoinAnalysisVisualization {
  constructor(container, parsed) {
    this.container = container;
    this.parsed = parsed;
  }
  clear() { this.container.innerHTML = ''; }

  badgeClass(type) {
    const t = (type || '').toLowerCase();
    if (t.includes('inner')) return 'join-type--inner-join';
    if (t.includes('left')) return 'join-type--left-join';
    if (t.includes('right')) return 'join-type--right-join';
    if (t.includes('full')) return 'join-type--full-join';
    if (t.includes('cross')) return 'join-type--cross-join';
    return 'join-type--join';
  }

  render() {
    this.clear();
    const joins = this.parsed?.joins || [];
    if (!joins.length) {
      this.container.innerHTML = `<div class="empty-state"><h4>No JOINs to Analyze</h4></div>`;
      return;
    }
    joins.forEach((j, idx) => {
      const item = document.createElement('div');
      item.className = 'join-item';
      item.innerHTML = `
        <div class="join-header">
          <div><strong>Table:</strong> ${sanitize(j.table)}${j.alias && j.alias !== j.table ? ` <em>(${sanitize(j.alias)})</em>` : ''}</div>
          <div class="join-type ${this.badgeClass(j.type)}">${sanitize(j.type)}</div>
        </div>
        <div style="margin-top:6px;">
          <strong>Condition:</strong> ${sanitize(j.condition || '(none)')}
        </div>
      `;
      this.container.appendChild(item);
    });
  }
}

/***********************
 * Main Application
 ***********************/
class SQLVisualizer {
  constructor() {
    this.initializeElements();
    this.setupEventListeners();
    this.loadSampleQueries();
    this.showStatus('Ready to visualize SQL queries', 'success');
    this.activeTab = 'structure';
    this.structureDiagramInstance = null;
  }

  initializeElements() {
    this.sqlInput = el('#sqlInput');
    this.visualizeBtn = el('#visualizeBtn');
    this.sampleQueriesSelect = el('#sampleQueries');
    this.queryStats = el('#queryStats');
    this.statusMessages = el('#statusMessages');

    // Tabs
    this.tabButtons = els('.tab-btn');
    this.tabPanels = {
      structure: el('#structure-tab'),
      relationships: el('#relationships-tab'),
      execution: el('#execution-tab'),
      joins: el('#joins-tab')
    };

    // Visualization containers
    this.structureContainer = el('#structureDiagram');
    this.executionContainer = el('#executionFlow');
    this.joinsContainer = el('#joinAnalysis');
    this.relationshipsContainer = el('#relationshipsDiagram');

    // Controls
    this.resetZoomBtn = el('#resetZoom');
    this.autoLayoutBtn = el('#autoLayout');
  }

  setupEventListeners() {
    this.visualizeBtn.addEventListener('click', () => this.visualizeQuery());
    this.sampleQueriesSelect.addEventListener('change', (e) => this.loadSampleQuery(e.target.value));

    // Tabs
    this.tabButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        this.tabButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const tab = btn.dataset.tab;
        Object.entries(this.tabPanels).forEach(([name, panel]) => {
          panel.classList.toggle('active', name === tab);
        });
        this.activeTab = tab;
      });
    });

    // Zoom/layout controls
    this.resetZoomBtn.addEventListener('click', () => {
      if (this.structureDiagramInstance) this.structureDiagramInstance.resetZoom();
    });
    this.autoLayoutBtn.addEventListener('click', () => {
      if (this.structureDiagramInstance) this.structureDiagramInstance.autoLayout();
    });

    // Global tooltip hide on ESC
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') Tooltip.hide();
    });
  }

  loadSampleQueries() {
    sampleQueries.forEach(query => {
      const option = document.createElement('option');
      option.value = query.query;
      option.textContent = query.name;
      this.sampleQueriesSelect.appendChild(option);
    });
  }

  loadSampleQuery(query) {
    if (query) {
      this.sqlInput.value = query;
      this.visualizeQuery();
    }
  }

  visualizeQuery() {
    const query = (this.sqlInput.value || '').trim();
    if (!query) {
      this.showStatus('Please enter a SQL query', 'warning');
      return;
    }

    try {
      window.currentQuery = query;
      window.parsedQuery = new SQLParser(query).parsed;

      this.updateQueryStats();
      this.renderVisualizations();
      this.showStatus('Query visualized successfully', 'success');

    } catch (error) {
      this.showStatus(`Error parsing query: ${error.message}`, 'error');
      console.error('Parser error:', error);
    }
  }

  updateQueryStats() {
    if (!window.parsedQuery) return;
    el('#tableCount').textContent = window.parsedQuery.tables.length;
    el('#joinCount').textContent = window.parsedQuery.joins.length;
    el('#conditionCount').textContent = window.parsedQuery.conditions.length;
    this.queryStats.classList.remove('hidden');
  }

  renderVisualizations() {
    const parsed = window.parsedQuery;

    // STRUCTURE
    this.structureDiagramInstance = new StructureDiagram(this.structureContainer, parsed);
    this.structureDiagramInstance.render();

    // EXECUTION
    new ExecutionFlowVisualization(this.executionContainer, parsed).render();

    // JOINS
    new JoinAnalysisVisualization(this.joinsContainer, parsed).render();

    // RELATIONSHIPS
    new RelationshipsDiagram(this.relationshipsContainer, parsed).render();
  }

  showStatus(message, type = 'info') {
    this.statusMessages.innerHTML = `<div class="status-message status-message--${type}">${sanitize(message)}</div>`;
    if (type === 'success' || type === 'info') {
      setTimeout(() => { this.statusMessages.innerHTML = ''; }, 3000);
    }
  }
}

// Initialize
document.addEventListener('DOMContentLoaded', () => { new SQLVisualizer(); });
