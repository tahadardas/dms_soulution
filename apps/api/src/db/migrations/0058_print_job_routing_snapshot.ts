import type { Database } from 'better-sqlite3';
import { ensureColumn } from '../introspect';
import type { Migration } from '../migrate';

export const migration: Migration = {
    version: '0058',
    name: 'print_job_routing_snapshot',
    up(db: Database): void {
        // Freeze the routing decision on every print job so later settings
        // changes can never move, duplicate, or re-target a queued job.
        // Purely additive: no job, history, template, or route row is modified
        // beyond backfilling NULL snapshot columns from the current printer record.
        ensureColumn(db, 'print_jobs', 'paper_width', 'INTEGER');
        ensureColumn(db, 'print_jobs', 'route_id', 'INTEGER');
        ensureColumn(db, 'print_jobs', 'branch_id', 'INTEGER');

        db.exec(`
            UPDATE print_jobs
            SET paper_width = (
                SELECT p.paper_width FROM printers p WHERE p.id = print_jobs.printer_id
            )
            WHERE paper_width IS NULL;

            UPDATE print_jobs
            SET branch_id = (
                SELECT p.branch_id FROM printers p WHERE p.id = print_jobs.printer_id
            )
            WHERE branch_id IS NULL;

            CREATE INDEX IF NOT EXISTS idx_print_jobs_route ON print_jobs(route_id);
            CREATE INDEX IF NOT EXISTS idx_print_jobs_branch ON print_jobs(branch_id);
            CREATE INDEX IF NOT EXISTS idx_print_jobs_device_paper ON print_jobs(device_id, paper_width);
        `);
    }
};

export default migration;
