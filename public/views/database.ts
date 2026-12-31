import type { DatabaseAnalysis, ViewActions } from '../browser-types.js';
import { escapeHtml as escape, formatText } from '../content.js';
import { renderAnalysisControls, renderAnalysisFreshness } from '../ui/analysis-controls.js';
import { renderIcon } from '../ui/icons.js';
import { renderAnalysisSidebarHeading } from '../ui/new-analysis.js';
import { renderSourceDisclosure, renderSourceList } from '../ui/source-links.js';

type Database = DatabaseAnalysis['databases'][number];
type Table = Database['tables'][number];
type Field = Table['fields'][number];

// Open a field's citations in a separate popover from its compact row control.
function renderDatabaseFieldSources(field: Field, id: string) {
  const references = renderSourceList(field.sources);
  if (!references) return '';
  const name = escape(field.name);

  return /* HTML */ `
    <button
      type="button"
      class="database-field-source-button"
      aria-label="Sources for ${name}"
      title="Sources for ${name}"
      popovertarget="${id}"
    >${renderIcon('file')}</button>
    <div
      class="database-field-source-popover"
      id="${id}"
      popover
      role="group"
      aria-label="Sources for ${name}"
    >
      <p>Sources for <code>${name}</code></p>
      ${references}
    </div>
  `;
}

// Show the stored field name and type alongside its purpose and source evidence.
function renderDatabaseField(field: Field, sourceId?: string) {
  return /* HTML */ `
    <tr>
      <th scope="row"><code>${escape(field.name)}</code></th>
      <td>${field.type === null ? 'Unknown' : `<code>${escape(field.type)}</code>`}</td>
      <td>${formatText(field.description)}</td>
      ${sourceId ? /* HTML */ `
        <td class="database-field-source-cell">
          ${renderDatabaseFieldSources(field, sourceId)}
        </td>
      ` : ''}
    </tr>
  `;
}

// Lay out the field names, types, and explanations in a semantic table.
function renderDatabaseFields({ name, fields }: Table, idPrefix: string) {
  if (!fields.length) return /* HTML */ `
    <p class="database-empty">No fields could be determined from the available source.</p>
  `;
  const hasSources = fields.some(
    // Reserve the icon column only when at least one field has citations.
    (field) => field.sources?.length,
  );

  return /* HTML */ `
    <table class="database-fields" aria-label="Fields in ${escape(name)}">
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">Type</th>
          <th scope="col">Description</th>
          ${hasSources ? /* HTML */ `
            <th class="database-field-source-cell" scope="col" aria-label="Sources"></th>
          ` : ''}
        </tr>
      </thead>
      <tbody>
        ${fields.map(
          // Use the field's position so repeated names across tables have distinct popovers.
          (field, index) => renderDatabaseField(
            field, hasSources ? `${idPrefix}-${index}` : undefined,
          ),
        ).join('')}
      </tbody>
    </table>
  `;
}

// Identify each object by position because different databases can share table names.
function renderDatabaseInfoButton(name: string, databaseIndex: number, tableIndex?: number) {
  const label = `Description and sources for ${escape(name)}`;

  return /* HTML */ `
    <button
      type="button"
      class="icon-button database-info-button"
      data-database-info="${databaseIndex}"
      ${tableIndex === undefined ? '' : `data-table-index="${tableIndex}"`}
      aria-haspopup="dialog"
      aria-controls="database-info-dialog"
      aria-label="${label}"
      title="${label}"
    >${renderIcon('file')}</button>
  `;
}

// Show the selected database or table with its citations already expanded.
export function renderDatabaseInfo(item: Database | Table) {
  const sources = renderSourceList(item.sources);

  return /* HTML */ `
    <p class="node-description">${formatText(item.description)}</p>
    ${sources ? /* HTML */ `
      <section class="database-info-sources">
        <h3>Sources</h3>
        ${sources}
      </section>
    ` : ''}
  `;
}

// Keep each table visible in the inventory and let readers expand its field definitions.
function renderDatabaseTable(
  table: Table, open: boolean, databaseIndex: number, tableIndex: number,
) {
  const count = table.fields.length;

  return /* HTML */ `
    <details class="database-table" ${open ? 'open' : ''}>
      <summary>
        ${renderIcon('chevron')}
        <span class="database-table-name">
          <code>${escape(table.name)}</code>
          ${renderDatabaseInfoButton(table.name, databaseIndex, tableIndex)}
        </span>
        <span class="database-field-count">
          ${table.kind === 'collection' ? 'Collection · ' : ''}${count}
          ${count === 1 ? 'field' : 'fields'}
        </span>
      </summary>
      <div class="database-table-body">
        ${renderDatabaseFields(table, `database-field-sources-${databaseIndex}-${tableIndex}`)}
      </div>
    </details>
  `;
}

// Group tables and collections by the database engine and configured destination.
function renderDatabaseEntry(database: Database, openFirst: boolean, databaseIndex: number) {
  const { name, type, tables } = database;

  return /* HTML */ `
    <section class="database-entry">
      <header class="database-entry-heading">
        <h3>${renderIcon('database')}<span>${escape(name)}</span></h3>
        ${renderDatabaseInfoButton(name, databaseIndex)}
        <span class="database-engine">${escape(type ?? 'Unknown engine')}</span>
      </header>
      ${tables.length ? /* HTML */ `
        <div class="database-table-list">
          ${tables.map(
            // Open the first available table as an example while keeping the catalog scannable.
            (table, index) => renderDatabaseTable(
              table, openFirst && index === 0, databaseIndex, index,
            ),
          ).join('')}
        </div>
      ` : /* HTML */ `
        <p class="database-empty">No tables or collections were identified in source.</p>
      `}
    </section>
  `;
}

// List saved database inventories beside the action to discover a new one.
function renderSavedDatabases(
  analyses: DatabaseAnalysis[], id: string, { projectUrl, actionsBusy }: ViewActions,
) {
  return /* HTML */ `
    <aside class="sidebar">
      ${renderAnalysisSidebarHeading('database', 'Saved Database analyses', { busy: actionsBusy })}
      <nav class="flow-options" aria-label="Saved Database analyses">
        ${analyses.map(
          // Mark the inventory currently open in the workspace.
          (analysis) => /* HTML */ `
            <a
              class="flow-option ${analysis.id === id ? 'active' : ''}"
              href="${escape(projectUrl('database', analysis.id))}"
              ${analysis.id === id ? 'aria-current="page"' : ''}
            >
              <strong>${escape(analysis.title)}</strong>
            </a>
          `,
        ).join('')}
      </nav>
    </aside>
  `;
}

// Render the selected database inventory with its saved-result controls and source limitations.
export function renderDatabaseView(
  analyses: DatabaseAnalysis[], selected: DatabaseAnalysis,
  { projectUrl, actionsBusy }: ViewActions,
) {
  const { id, title, description, databases, sources, notes, sourceComparison } = selected;
  const firstWithTables = databases.find(
    // Skip databases without known tables when choosing the initial disclosure.
    (database) => database.tables.length > 0,
  );

  return /* HTML */ `
    <div class="workspace database-workspace">
      ${renderSavedDatabases(analyses, id, { projectUrl, actionsBusy })}
      <article class="database-content">
        <div class="content-heading">
          <div>
            <h2>${escape(title)}</h2>
            <p class="lead">${formatText(description)}</p>
            ${renderSourceDisclosure(sources)}
          </div>
          ${renderAnalysisControls('database', id, { busy: actionsBusy, sourceComparison })}
        </div>
        ${renderAnalysisFreshness(sourceComparison)}
        ${databases.length ? /* HTML */ `
          <div class="database-inventory">
            ${databases.map(
              // Retain the inventory's grouping and show one table's fields immediately.
              (database, index) => renderDatabaseEntry(
                database, database === firstWithTables, index,
              ),
            ).join('')}
          </div>
        ` : /* HTML */ `
          <p class="database-empty">No databases were identified in the available source.</p>
        `}
        ${notes.length ? /* HTML */ `
          <section class="database-notes">
            <h3>Notes</h3>
            <ul>
              ${notes.map(
                // Describe any schemas or fields that could not be resolved from source.
                (note) => `<li>${formatText(note)}</li>`,
              ).join('')}
            </ul>
          </section>
        ` : ''}
      </article>
    </div>
  `;
}
