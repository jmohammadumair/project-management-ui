/* ============================================================================
 * View1.controller.js — Main Application Controller
 * TABLE OF CONTENTS (Section Navigation Index)
 * ============================================================================
 *   1. Constants & Ticket Import Field Definitions............ Line   37
 *   2. OData V4 Helpers, Date & LocalStorage Utilities........ Line   59
 *   3. Controller Initialization & Backend Data Loading....... Line  191
 *   4. Analytics, Projections & Portfolio Filters............. Line  586
 *   5. Dialog Fragment Helpers................................ Line  741
 *   6. Projects CRUD & Required Roles......................... Line  759
 *   7. Templates CRUD & CSV Template Import................... Line  947
 *   8. Project Deletion....................................... Line 1326
 *   9. Resources CRUD & Price Profile Calculation............. Line 1470
 *   10. Resource Allocations CRUD............................. Line 1686
 *   11. Project WBS Scheduling, CRUD & Excel/CSV Import....... Line 1845
 *   12. Timeline / Gantt Chart Computation.................... Line 2680
 *   13. Value Formatters (Currency & Date).................... Line 2902
 *   14. My Timesheet — Employee Tasks, Timers & Work Logs..... Line 2920
 *   15. E-Diary — Consolidated Reporting, Filters & Deletion.. Line 3552
 *   16. Tickets Allocation — Multi-Assignee, Status & CRUD.... Line 3894
 *   17. Tickets Excel/CSV Import, Mapping & Reconciliation.... Line 4541
 *   18. Decimal Formatter..................................... Line 5034
 * ============================================================================ */

sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat"
], (Controller, JSONModel, MessageToast, MessageBox, DateFormat) => {
    "use strict";

    const BATCH_GROUP = "$auto";

    return Controller.extend("projectmanagement.controller.View1", {
        // ============================================================================
        // SECTION 1. Constants & Ticket Import Field Definitions
        // ============================================================================
        _customRolesStorageKey: "customRoles",

        // Target fields for the Tickets Allocation import mapping dialog. `headerField` is the
        // matching column on the TicketImportTemplates entity used to persist a project's confirmed
        // mapping; `aliases` are the legacy auto-match candidates used only as a default guess.
        _TICKET_IMPORT_FIELDS: [
            { key: "date", label: "Date", headerField: "dateHeader", aliases: ["Date", "Created At", "date", "Date Ref", "Date Logged", "Created", "Opened"] },
            { key: "module", label: "Module", headerField: "moduleHeader", aliases: ["Module", "Area", "Category", "module", "Module Name", "Task type", "Assignment group"] },
            { key: "ticketNo", label: "Ticket No / Ref", headerField: "ticketNoHeader", aliases: ["Ticket No", "Ticket Ref", "Reference", "ID", "ticketNo", "Ticket #", "Number"] },
            { key: "description", label: "Description", headerField: "descriptionHeader", aliases: ["Description", "Descrption", "Ticket Description", "Summary", "Details", "description", "Subject", "Desc", "Task Description", "Ticket Desc", "Short Description"] },
            { key: "resource", label: "Assign", headerField: "resourceHeader", aliases: ["Resource", "Employee", "Assigned To", "Owner", "resource", "Assigned Resource", "Assign", "Assigned to"] },
            // "Re-Assign" (onBehalfOf) is intentionally not mapped during import — reassigning a
            // ticket is a follow-up action taken after import (Edit Ticket dialog), not something
            // that should be silently guessed from an uploaded column.
            { key: "hours", label: "Planned Hours", headerField: "hoursHeader", aliases: ["Hours", "Planned Hour", "Planned Hours", "Estimate", "Time", "hours"] },
            { key: "priority", label: "Priority", headerField: "priorityHeader", aliases: ["Priority"] },
            { key: "status", label: "Status", headerField: "statusHeader", aliases: ["Status", "State"] }
        ],

        // ============================================================================
        // SECTION 2. OData V4 Helpers, Date & LocalStorage Utilities
        // ============================================================================
        _getODataModel: function () {
            const oComp = this.getOwnerComponent();
            // Use getModel() with no args to avoid "sModelName must be a string or omitted" when "" is not accepted
            return oComp.getModel();
        },

        _createEntry: function (oODataModel, sPath, oPayload) {
            // Use 2 args only so mParameters is not mistaken for aSorters (Unsupported sorter: [object Object])
            const oListBinding = oODataModel.bindList(sPath);
            const oContext = oListBinding.create();
            if (oPayload && oContext.setProperty) {
                Object.keys(oPayload).forEach(function (key) {
                    oContext.setProperty(key, oPayload[key]);
                });
            }
            return oContext;
        },

        // Resolves an OData V4 context for a single entity by key, via a list binding.
        // NOTE: bindContext("/Entity(key)").getBoundContext() must NOT be used for this — on a
        // freshly created context binding getBoundContext() is undefined until the binding
        // resolves, so the setProperty() call that followed threw a TypeError that the caller's
        // catch swallowed into a console line. That is why ticket status / assignee progress
        // writes silently never reached the backend. This mirrors the pattern in
        // onSaveEditTicket, which does persist correctly.
        _findEntityContextById: async function (oODataModel, sEntitySet, sId) {
            if (!sId) return null;
            const oListBinding = oODataModel.bindList("/" + sEntitySet);
            const aContexts = await oListBinding.requestContexts(0, 5000);
            return aContexts.find(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o && (String(o.ID) === String(sId) || String(o.id) === String(sId));
            }) || null;
        },

        _repairLegacyTicketWorkLogs: async function (oODataModel, aWorkLogs, aTickets) {
            const ticketIds = new Set((aTickets || []).map(t => String(t.id)));
            const legacyLogs = (aWorkLogs || []).filter(wl =>
                wl.id &&
                !wl.ticket_ID &&
                wl.wbs_ID &&
                ticketIds.has(String(wl.wbs_ID))
            );

            if (!legacyLogs.length) {
                return;
            }

            try {
                const legacyIds = new Set(legacyLogs.map(wl => String(wl.id)));
                const oListBinding = oODataModel.bindList("/WorkLogs");
                const aContexts = await oListBinding.requestContexts(0, 5000);

                aContexts.forEach(oCtx => {
                    const obj = oCtx.getObject();
                    if (!obj || !legacyIds.has(String(obj.ID))) {
                        return;
                    }
                    oCtx.setProperty("ticket_ID", obj.wbs_ID);
                    oCtx.setProperty("wbs_ID", null);
                });

                await oODataModel.submitBatch(BATCH_GROUP);

                legacyLogs.forEach(wl => {
                    wl.ticket_ID = wl.wbs_ID;
                    wl.wbs_ID = null;
                });
                console.info("[E-Diary] Repaired legacy ticket WorkLogs:", legacyLogs.length);
            } catch (e) {
                console.warn("[E-Diary] Failed to repair legacy ticket WorkLogs", e);
            }
        },

        _formatDateForOData: function (dateVal) {
            if (!dateVal) return null;
            const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
            if (isNaN(d.getTime())) return null;
            return d.toISOString().slice(0, 10);
        },

        _getPersistedCustomRoles: function () {
            try {
                const aRoles = JSON.parse(localStorage.getItem(this._customRolesStorageKey) || "[]");
                if (!Array.isArray(aRoles)) return [];
                return aRoles
                    .map(function (r) { return (r || "").toString().trim(); })
                    .filter(Boolean);
            } catch (e) {
                return [];
            }
        },

        _savePersistedCustomRoles: function (aRoles) {
            const uniqueRoles = Array.from(new Set(
                (aRoles || [])
                    .map(function (r) { return (r || "").toString().trim(); })
                    .filter(Boolean)
            ));
            localStorage.setItem(this._customRolesStorageKey, JSON.stringify(uniqueRoles));
        },

        _parseDateToUtcMidnightTimestamp: function (dateVal) {
            if (!dateVal) return NaN;

            let d;
            if (dateVal instanceof Date) {
                d = new Date(dateVal.getTime());
            } else if (typeof dateVal === "string") {
                const s = dateVal.trim();
                if (!s) return NaN;

                const ymdMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
                if (ymdMatch) {
                    return Date.UTC(
                        parseInt(ymdMatch[1], 10),
                        parseInt(ymdMatch[2], 10) - 1,
                        parseInt(ymdMatch[3], 10)
                    );
                }
                d = new Date(s);
            } else {
                d = new Date(dateVal);
            }

            if (!d || isNaN(d.getTime())) return NaN;
            return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
        },

        // ============================================================================
        // SECTION 3. Controller Initialization & Backend Data Loading
        // ============================================================================
        onInit() {
            const oData = {
                activeTab: "projects",
                availableRoles: [],

                projects: [],
                resources: [],
                allocations: [],

                editingProjectId: null,
                editingResourceId: null,
                newCustomRole: "",
                newProject: { requiredRoles: [] },
                newResource: { roles: [] },
                newAllocation: { projectId: "" },
                newAllocationSlots: [],
                selectedProjectCapacity: 0,

                filters: { projectId: "", resourceId: "" },

                tickets: [],
                ticketsForSelectedProject: [],
                ticketsSelectedProjectId: "",
                newTicket: { date: "", module: "", ticketNo: "", description: "", resourceId: "", onBehalfOfId: "", hours: "" },

                analytics: {
                    enrichedProjects: [], enrichedResources: [], projectionsByProject: [], projectionsByResource: [], summary: {}
                },

                uiState: {
                    showNewTemplate: false,
                    newTemplateName: "New Custom Template",
                    editingTemplatePath: null,
                    editingTemplateId: null
                },

                templates: [],
                ticketImportTemplates: [],
                ticketImportMapping: {},
                ticketImportHeaderOptions: [],
                ticketAssignments: [],
                reassignTargetOptions: [],
                importReconcile: { pending: null, modules: [], employees: [], resourceOptions: [] },

                wbsTasks: [],
                wbsTasksForSelectedProject: [],
                wbsSelectedProjectId: "",
                wbsImportTemplateId: "",

                timelineSelectedProjectId: "",
                timelineActiveSection: "tasks",
                timelineData: { tasks: [], weeks: [] },
                timelineResourceData: [],
                employeeSelectedResourceId: "",
                onBehalfOfId: "",
                employeeTasks: [],
                employeeTickets: [],

                timesheets: [], // actually EDiaryView now
                timesheetsForDisplay: [],
                timesheetFilters: { projectId: "", employeeId: "", status: "" },
                timesheetSummary: { totalEntries: 0, totalHours: 0, billableHours: 0, nonBillableHours: 0 },
                newWorkLog: {}
            };

            const oModel = new JSONModel(oData);
            this.getView().setModel(oModel);
            this._loadBackendData();
        },

        _loadBackendData: async function () {
            const oODataModel = this._getODataModel();
            const oViewModel = this.getView().getModel();

            const loadList = async (sPath) => {
                const oListBinding = oODataModel.bindList(sPath);
                // Without an explicit length, requestContexts() only returns the binding's default
                // page (100 rows), silently truncating once an entity set grows past that — request a
                // generously large page instead so every row actually loads into the app.
                const aContexts = await oListBinding.requestContexts(0, 10000);
                return aContexts.map((oCtx) => oCtx.getObject());
            };

            try {
                const [
                    aProjectsRaw,
                    aResourcesRaw,
                    aAllocationsRaw,
                    aProjectRolesRaw,
                    aResourceRolesRaw,
                    aTemplatesRaw,
                    aTemplatePhasesRaw,
                    aTemplateTasksRaw,
                    aWbsTasksRaw,
                    aWorkLogsRaw,
                    aEDiaryViewRaw,
                    aTicketsRaw,
                    aTicketImportTemplatesRaw,
                    aTicketAssignmentsRaw
                ] = await Promise.all([
                    loadList("/Projects"),
                    loadList("/Resources"),
                    loadList("/Allocations"),
                    loadList("/ProjectRoles"),
                    loadList("/ResourceRoles"),
                    loadList("/Templates"),
                    loadList("/TemplatePhases"),
                    loadList("/TemplateTasks"),
                    loadList("/WBSTasks"),
                    loadList("/WorkLogs"),
                    loadList("/EDiaryView").catch(() => []),
                    loadList("/Tickets").catch(() => []),
                    loadList("/TicketImportTemplates").catch(() => []),
                    loadList("/TicketAssignments").catch(() => [])
                ]);

                const mProjRolesByProject = {};
                aProjectRolesRaw.forEach((pr) => {
                    const sProjId = pr.project_ID;
                    if (!sProjId) {
                        return;
                    }
                    if (!mProjRolesByProject[sProjId]) {
                        mProjRolesByProject[sProjId] = [];
                    }
                    mProjRolesByProject[sProjId].push({
                        role: pr.role,
                        count: pr.count
                    });
                });

                const mResRolesByResource = {};
                aResourceRolesRaw.forEach((rr) => {
                    const sResId = rr.resource_ID;
                    if (!sResId) {
                        return;
                    }
                    if (!mResRolesByResource[sResId]) {
                        mResRolesByResource[sResId] = [];
                    }
                    mResRolesByResource[sResId].push(rr.role);
                });

                // Read the persisted project→template mapping from localStorage
                let mProjectTemplateMap = {};
                try {
                    mProjectTemplateMap = JSON.parse(localStorage.getItem("projectTemplateMap") || "{}");
                } catch (ignore) { }

                const aProjects = aProjectsRaw.map((p) => {
                    return {
                        id: p.ID,
                        name: p.name,
                        budget: Number(p.budget) || 0,
                        startDate: p.startDate,
                        endDate: p.endDate,
                        templateId: mProjectTemplateMap[p.ID] || "",
                        requiredRoles: mProjRolesByProject[p.ID] || []
                    };
                });

                const aResources = aResourcesRaw.map((r) => {
                    return {
                        id: r.ID,
                        name: r.name,
                        type: r.type,
                        salary: Number(r.salary) || 0,
                        officeCost: Number(r.officeCost) || 0,
                        overheadCost: Number(r.overheadCost) || 0,
                        hourlyRate: Number(r.hourlyRate) || 0,
                        roles: mResRolesByResource[r.ID] || []
                    };
                });

                const aAllocations = aAllocationsRaw.map((a) => {
                    return {
                        id: a.ID,
                        projectId: a.project_ID,
                        resourceId: a.resource_ID,
                        role: a.role,
                        hours: a.hours
                    };
                });

                const oRoleSet = new Set();
                aProjectRolesRaw.forEach((pr) => {
                    if (pr.role) {
                        oRoleSet.add(pr.role);
                    }
                });
                aResourceRolesRaw.forEach((rr) => {
                    if (rr.role) {
                        oRoleSet.add(rr.role);
                    }
                });
                this._getPersistedCustomRoles().forEach(function (role) {
                    oRoleSet.add(role);
                });

                // --- Assemble Templates with nested phases and tasks ---
                const mTasksByPhase = {};
                aTemplateTasksRaw.forEach((tt) => {
                    const sPhaseId = tt.phase_ID;
                    if (!sPhaseId) return;
                    if (!mTasksByPhase[sPhaseId]) mTasksByPhase[sPhaseId] = [];
                    mTasksByPhase[sPhaseId].push({
                        id: tt.ID,
                        name: tt.name,
                        role: tt.role,
                        defaultHours: tt.defaultHours,
                        sequence: tt.sequence
                    });
                });

                const mPhasesByTemplate = {};
                aTemplatePhasesRaw.forEach((tp) => {
                    const sTplId = tp.template_ID;
                    if (!sTplId) return;
                    if (!mPhasesByTemplate[sTplId]) mPhasesByTemplate[sTplId] = [];
                    const phaseTasks = (mTasksByPhase[tp.ID] || []).sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
                    mPhasesByTemplate[sTplId].push({
                        id: tp.ID,
                        name: tp.name,
                        sequence: tp.sequence,
                        tasks: phaseTasks
                    });
                });

                const aTemplates = aTemplatesRaw.map((t) => {
                    const phases = (mPhasesByTemplate[t.ID] || []).sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
                    return {
                        id: t.ID,
                        name: t.name,
                        phases: phases
                    };
                });

                // --- Map WBSTasks to local format ---
                const aWbsTasks = aWbsTasksRaw.map((w) => {
                    return {
                        id: w.ID,
                        projectId: w.project_ID,
                        phaseName: w.phaseName,
                        name: w.name,
                        role: w.role,
                        resourceId: w.resource_ID || '',
                        hours: w.hours,
                        startDate: w.startDate,
                        endDate: w.endDate,
                        status: w.status || 'Not Started',
                        sequence: w.sequence,
                        predecessor: w.predecessor_ID || '',
                        reallocatedToId: w.reallocatedTo_ID || ''
                    };
                });

                // --- Map WorkLogs ---
                const aWorkLogs = aWorkLogsRaw.map(wl => ({
                    id: wl.ID,
                    wbs_ID: wl.wbs_ID,
                    ticket_ID: wl.ticket_ID || null,
                    employee_ID: wl.employee_ID,
                    date: wl.date,
                    hours: Number(wl.hours) || 0,
                    isBillable: wl.isBillable,
                    nonBillableType: wl.nonBillableType,
                    description: wl.description
                }));

                // --- Map EDiaryView ---
                const aEDiaryView = aEDiaryViewRaw.map(ed => ({
                    id: ed.ID,
                    date: ed.date,
                    hours: Number(ed.hours) || 0,
                    isBillable: ed.isBillable,
                    nonBillableType: ed.nonBillableType,
                    description: ed.description,
                    employeeId: ed.employeeId,
                    employeeName: ed.employeeName,
                    wbsId: ed.wbsId,
                    ticketId: ed.ticketId,
                    ticketNo: ed.ticketNo,
                    ticketDescription: ed.ticketDescription,
                    taskName: ed.taskName,
                    phaseName: ed.phaseName,
                    projectId: ed.projectId,
                    projectName: ed.projectName
                }));

                // Debug: E-Diary fetch/mapping check for Reporting Data table
                console.groupCollapsed("[E-Diary] Fetch + Map Check");
                console.log("Raw /EDiaryView count:", aEDiaryViewRaw.length);
                console.log("Mapped eDiaryView count:", aEDiaryView.length);
                console.table(
                    aEDiaryView.slice(0, 10).map(function (r) {
                        return {
                            id: r.id,
                            date: r.date,
                            employeeName: r.employeeName,
                            projectName: r.projectName,
                            ticketId: r.ticketId,
                            ticketNo: r.ticketNo,
                            ticketDescription: r.ticketDescription,
                            taskName: r.taskName,
                            description: r.description,
                            hours: r.hours,
                            status: r.status,
                            isBillable: r.isBillable,
                            nonBillableType: r.nonBillableType
                        };
                    })
                );
                console.groupEnd();

                // --- Map Ticket Assignments (additional employees working a ticket alongside
                // the primary resource/onBehalfOf fields above) ---
                const aTicketAssignments = aTicketAssignmentsRaw.map(a => {
                    const res = aResources.find(r => r.id === a.resource_ID);
                    const reassignedRes = aResources.find(r => r.id === a.reassignedTo_ID);
                    return {
                        id: a.ID,
                        ticketId: a.ticket_ID || '',
                        resourceId: a.resource_ID || '',
                        resourceName: res ? res.name : '',
                        hours: a.hours || 0,
                        percent: a.percent != null ? a.percent : null,
                        status: a.status || 'Active',
                        progress: a.progress || 'Not Started',
                        reassignedToId: a.reassignedTo_ID || '',
                        reassignedToName: reassignedRes ? reassignedRes.name : ''
                    };
                });

                // --- Map Tickets ---
                const aTickets = aTicketsRaw.map(t => {
                    const proj = aProjects.find(p => p.id === t.project_ID);
                    const res = aResources.find(r => r.id === t.resource_ID);
                    const onBehalf = aResources.find(r => r.id === t.onBehalfOf_ID);
                    const aActiveAssignments = aTicketAssignments.filter(a => a.ticketId === t.ID && a.status !== 'Removed');
                    return {
                        id: t.ID,
                        projectId: t.project_ID || '',
                        projectName: proj ? proj.name : '',
                        date: t.date,
                        module: t.module,
                        ticketNo: t.ticketNo,
                        description: t.description,
                        priority: t.priority || 'Medium',
                        hours: t.hours || 0,
                        status: t.status || 'Not Started',
                        resourceId: t.resource_ID || '',
                        resourceName: res ? res.name : '',
                        onBehalfOfId: t.onBehalfOf_ID || '',
                        onBehalfOfName: onBehalf ? onBehalf.name : '',
                        assignmentCount: aActiveAssignments.length,
                        assignmentNames: aActiveAssignments.map(a => a.resourceName).filter(Boolean).join(', '),
                        reassignmentSummary: aActiveAssignments
                            .filter(a => a.reassignedToId)
                            .map(a => a.resourceName + ' → ' + a.reassignedToName)
                            .join(', ')
                    };
                });

                await this._repairLegacyTicketWorkLogs(oODataModel, aWorkLogs, aTickets);

                oViewModel.setProperty("/projects", aProjects);
                oViewModel.setProperty("/resources", aResources);
                oViewModel.setProperty("/allocations", aAllocations);
                oViewModel.setProperty("/availableRoles", Array.from(oRoleSet));
                oViewModel.setProperty("/templates", aTemplates);
                oViewModel.setProperty("/wbsTasks", aWbsTasks);
                oViewModel.setProperty("/workLogs", aWorkLogs);
                oViewModel.setProperty("/eDiaryView", aEDiaryView);
                oViewModel.setProperty("/tickets", aTickets);
                oViewModel.setProperty("/ticketImportTemplates", aTicketImportTemplatesRaw);
                oViewModel.setProperty("/ticketAssignments", aTicketAssignments);

                this._calculateAnalytics();
                this._computeWbsTasks();
                this._computeTimelineData();
                this._computeTimesheetData(); // This will just format and filter EDiaryView
                this._computeTicketsForSelectedProject();
                if (this.getView().getModel().getProperty("/employeeSelectedResourceId")) {
                    this._computeEmployeeTasks();
                }
            } catch (e) {
                MessageToast.show("Failed to load data from service");
                // eslint-disable-next-line no-console
                console.error("Error loading data from CAP service", e);
            }
        },

        // ============================================================================
        // SECTION 4. Analytics, Projections & Portfolio Filters
        // ============================================================================
        getWorkingHours: function (startStr, endStr) {
            if (!startStr || !endStr) return 0;
            const s = new Date(startStr + 'T00:00:00');
            const e = new Date(endStr + 'T00:00:00');
            if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return 0;
            let count = 0;
            const cur = new Date(s);
            while (cur <= e) {
                const day = cur.getDay();
                if (day !== 0 && day !== 6) count++;
                cur.setDate(cur.getDate() + 1);
            }
            return count * 8;
        },

        _calculateAnalytics: function () {
            const oModel = this.getView().getModel();
            const data = oModel.getData();
            const MAX_HOURS = 2080;

            const enrichedProjects = data.projects.map(p => {
                let actualCost = 0;
                const workingHoursPerResource = this.getWorkingHours(p.startDate, p.endDate);
                const assignedResources = data.allocations
                    .filter(a => a.projectId === p.id && a.resourceId) // Only include actual allocations with a valid resourceId
                    .map(a => {
                        const res = data.resources.find(r => r.id === a.resourceId);
                        if (res) actualCost += a.hours * res.hourlyRate;
                        const weekendHrs = Math.max(0, a.hours - workingHoursPerResource);
                        return { name: res?.name || 'Unknown', role: a.role || 'Unassigned', hours: a.hours, weekendHrs: weekendHrs };
                    });

                const standardCapacity = workingHoursPerResource * (assignedResources.length || 1);
                const template = data.templates.find(t => t.id === p.templateId);
                const templateName = template ? template.name : "None";

                return { ...p, assignedResources, actualCost, standardCapacity, templateName };
            });

            const enrichedResources = data.resources.map(r => {
                const assignedProjects = new Set();
                data.allocations.filter(a => a.resourceId === r.id).forEach(a => {
                    const p = data.projects.find(proj => proj.id === a.projectId);
                    if (p) assignedProjects.add(p.name);
                });
                return { ...r, assignedProjects: Array.from(assignedProjects).join(', ') || 'None' };
            });

            let projectionsByProject = data.projects.map(p => {
                let allocatedCost = 0;
                const activeResources = new Set();
                data.allocations.filter(a => a.projectId === p.id).forEach(alloc => {
                    const res = data.resources.find(r => r.id === alloc.resourceId);
                    if (res) {
                        allocatedCost += alloc.hours * res.hourlyRate;
                        activeResources.add(res.name);
                    }
                });

                // Calculate allocated hours from Tickets
                const allocatedPlanHours = (data.tickets || [])
                    .filter(t => t.projectId === p.id)
                    .reduce((sum, t) => sum + (t.hours || 0), 0);

                const remaining = p.budget - allocatedCost;
                let statusState = "Success";
                if (remaining < 0) statusState = "Error"; else if (remaining < 10000) statusState = "Warning";
                return { ...p, allocatedCost, remaining, resourceCount: activeResources.size, statusState, allocatedPlanHours };
            });

            let projectionsByResource = data.resources.map(r => {
                let totalHours = 0, totalStandardHours = 0, totalWeekendHours = 0;
                const projectNames = new Set();
                const allocationsBreakdown = [];
                let colorIndex = 0;

                data.allocations.filter(a => a.resourceId === r.id).forEach(alloc => {
                    totalHours += alloc.hours;
                    const proj = data.projects.find(p => p.id === alloc.projectId);
                    if (proj) projectNames.add(proj.name);

                    const projCapacity = proj ? this.getWorkingHours(proj.startDate, proj.endDate) : 0;
                    totalStandardHours += Math.min(alloc.hours, projCapacity);
                    totalWeekendHours += Math.max(0, alloc.hours - projCapacity);

                    allocationsBreakdown.push({
                        projectName: proj ? proj.name : 'Unknown',
                        hours: alloc.hours,
                        percentage: ((alloc.hours / MAX_HOURS) * 100) + "%",
                        colorKey: String(colorIndex++ % 4) // <--- CHANGED THIS LINE
                    });
                });

                allocationsBreakdown.forEach(ab => {
                    if (totalHours > MAX_HOURS) ab.percentage = ((ab.hours / totalHours) * 100) + "%";
                });

                // Calculate total ticket hours assigned to this resource
                const totalTaskHours = (data.tickets || [])
                    .filter(t => t.resourceId === r.id)
                    .reduce((sum, t) => sum + (t.hours || 0), 0);
                const extraTaskHours = Math.max(0, totalTaskHours - totalHours);

                return {
                    ...r, totalHours, totalStandardHours, totalWeekendHours,
                    totalTaskHours, extraTaskHours,
                    totalBilled: totalHours * r.hourlyRate,
                    projectsAssigned: Array.from(projectNames).join(', ') || 'None',
                    statusText: totalHours > MAX_HOURS ? "Over Occupied" : "Within Capacity",
                    statusState: totalHours > MAX_HOURS ? "Error" : "Success",
                    utilizationPercent: (totalHours / MAX_HOURS) * 100,
                    utilizationDisplay: `${Math.round((totalHours / MAX_HOURS) * 100)}%`,
                    allocationsBreakdown
                };
            });

            const totalBudget = data.projects.reduce((sum, p) => sum + p.budget, 0);
            const totalCost = projectionsByProject.reduce((sum, p) => sum + p.allocatedCost, 0);
            // Sum the total standard hours capacity across all active projects' timelines
            const totalCapacity = enrichedProjects.reduce((sum, p) => sum + (p.standardCapacity || 0), 0);
            // Sum the new allocatedPlanHours (from WBS tasks) across all projects
            const totalAllocatedHours = projectionsByProject.reduce((sum, p) => sum + (p.allocatedPlanHours || 0), 0);

            const summary = {
                totalBudget, totalCost,
                budgetConsumption: totalBudget ? (totalCost / totalBudget) * 100 : 0,
                totalCapacity, totalAllocatedHours,
                hoursUtilization: totalCapacity ? (totalAllocatedHours / totalCapacity) * 100 : 0
            };

            if (data.filters.projectId) {
                projectionsByProject = projectionsByProject.filter(p => p.id === data.filters.projectId);
                projectionsByResource = projectionsByResource.filter(r => data.allocations.some(a => a.resourceId === r.id && a.projectId === data.filters.projectId));
            }
            if (data.filters.resourceId) {
                projectionsByProject = projectionsByProject.filter(p => data.allocations.some(a => a.projectId === p.id && a.resourceId === data.filters.resourceId));
                projectionsByResource = projectionsByResource.filter(r => r.id === data.filters.resourceId);
            }

            oModel.setProperty("/analytics/enrichedProjects", enrichedProjects);
            oModel.setProperty("/analytics/enrichedResources", enrichedResources);
            oModel.setProperty("/analytics/projectionsByProject", projectionsByProject);
            oModel.setProperty("/analytics/projectionsByResource", projectionsByResource);
            oModel.setProperty("/analytics/summary", summary);
        },

        onFilterChange: function () { this._calculateAnalytics(); },
        onClearFilters: function () {
            this.getView().getModel().setProperty("/filters", { projectId: "", resourceId: "" });
            this._calculateAnalytics();
        },

        // ============================================================================
        // SECTION 5. Dialog Fragment Helpers
        // ============================================================================
        _openDialog: function (sFragmentName) {
            const oView = this.getView();
            const sPath = "projectmanagement.view.fragments." + sFragmentName;

            if (!this["_p" + sFragmentName]) {
                this["_p" + sFragmentName] = this.loadFragment({ name: sPath }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this["_p" + sFragmentName].then(function (oDialog) { oDialog.open(); });
        },

        onCloseDialog: function (oEvent) { oEvent.getSource().getParent().close(); },

        // ============================================================================
        // SECTION 6. Projects CRUD & Required Roles
        // ============================================================================
        onAddProject: function () {
            const oModel = this.getView().getModel();
            const aProjects = oModel.getProperty("/projects") || [];
            let maxId = 0;
            aProjects.forEach(p => {
                const sId = (p.id || p.ID || "").toString();
                const numStr = sId.replace(/\D/g, "");
                if (numStr) {
                    const num = parseInt(numStr, 10);
                    if (num > maxId) maxId = num;
                }
            });
            const newId = `P${String(maxId + 1).padStart(3, '0')}`;
            oModel.setProperty("/editingProjectId", null);
            oModel.setProperty("/newProject", { id: newId, name: "", budget: null, startDate: "", endDate: "", requiredRoles: [], templateId: "", ticketImportMapping: {} });
            this._openDialog("CreateProject");
        },

        onEditProject: function (oEvent) {
            const oItem = oEvent.getSource().getBindingContext().getObject();
            const oModel = this.getView().getModel();
            const itemCopy = JSON.parse(JSON.stringify(oItem));
            // Read templateId from localStorage if not already set on item
            if (!itemCopy.templateId) {
                try {
                    const mMap = JSON.parse(localStorage.getItem("projectTemplateMap") || "{}");
                    itemCopy.templateId = mMap[itemCopy.id] || "";
                } catch (ignore) { }
            }
            // Pre-load this project's saved ticket import mapping (if any) as the edit draft
            itemCopy.ticketImportMapping = this._getTicketImportMappingForProject(itemCopy.id) || {};
            // Store original template ID to detect changes on save
            oModel.setProperty("/editingOriginalTemplateId", itemCopy.templateId || "");
            oModel.setProperty("/editingProjectId", itemCopy.id);
            oModel.setProperty("/newProject", itemCopy);
            this._openDialog("CreateProject");
        },

        onAddRoleToProject: function () {
            const roles = this.getView().getModel().getProperty("/newProject/requiredRoles") || [];
            roles.push({ role: "", count: 1 });
            this.getView().getModel().setProperty("/newProject/requiredRoles", roles);
        },

        onDeleteRoleFromProject: function (oEvent) {
            const path = oEvent.getSource().getBindingContext().getPath();
            const idx = parseInt(path.split("/").pop());
            const roles = this.getView().getModel().getProperty("/newProject/requiredRoles");
            roles.splice(idx, 1);
            this.getView().getModel().setProperty("/newProject/requiredRoles", roles);
        },

        onAddCustomRole: function () {
            const oModel = this.getView().getModel();
            const newRole = (oModel.getProperty("/newCustomRole") || "").trim();
            const availableRoles = oModel.getProperty("/availableRoles") || [];
            if (newRole && !availableRoles.includes(newRole)) {
                availableRoles.push(newRole);
                oModel.setProperty("/availableRoles", availableRoles);
                this._savePersistedCustomRoles(availableRoles);
            }
            oModel.setProperty("/newCustomRole", "");
        },

        onSaveProject: async function () {
            const oView = this.getView();
            const oModel = oView.getModel();
            const newProj = oModel.getProperty("/newProject");
            const editId = oModel.getProperty("/editingProjectId");

            if (!newProj.name || !newProj.startDate || !newProj.endDate) {
                MessageToast.show("Please fill required fields");
                return;
            }
            if (!newProj.budget) newProj.budget = 0;

            const oODataModel = this._getODataModel();
            const sProjectId = (newProj.id || "").toString().trim();
            const sPathProject = "/Projects('" + encodeURIComponent(sProjectId) + "')";

            try {
                // Save the WBS-template association to localStorage (unrelated to Ticket Templates below)
                const mProjectTemplateMap = JSON.parse(localStorage.getItem("projectTemplateMap") || "{}");
                if (newProj.templateId) {
                    mProjectTemplateMap[sProjectId] = newProj.templateId;
                } else {
                    delete mProjectTemplateMap[sProjectId];
                }
                localStorage.setItem("projectTemplateMap", JSON.stringify(mProjectTemplateMap));

                if (editId) {
                    const oCtx = oODataModel.bindContext(sPathProject).getBoundContext();
                    oCtx.setProperty("name", newProj.name);
                    oCtx.setProperty("budget", parseFloat(newProj.budget) || 0);
                    oCtx.setProperty("startDate", this._formatDateForOData(newProj.startDate));
                    oCtx.setProperty("endDate", this._formatDateForOData(newProj.endDate));

                    const aExistingRoles = await this._loadProjectRolesForProject(oODataModel, sProjectId);
                    for (const oRoleCtx of aExistingRoles) {
                        if (oRoleCtx.delete) {
                            oRoleCtx.delete(BATCH_GROUP);
                        }
                    }
                    const requiredRoles = (newProj.requiredRoles || []).filter(r => r && r.role);
                    for (const r of requiredRoles) {
                        this._createEntry(oODataModel, "/ProjectRoles", {
                            project_ID: sProjectId,
                            role: r.role || "",
                            count: parseInt(r.count, 10) || 1
                        });
                    }
                } else {
                    this._createEntry(oODataModel, "/Projects", {
                        ID: sProjectId,
                        name: newProj.name,
                        budget: parseFloat(newProj.budget) || 0,
                        startDate: this._formatDateForOData(newProj.startDate),
                        endDate: this._formatDateForOData(newProj.endDate)
                    });
                    const requiredRoles = (newProj.requiredRoles || []).filter(r => r && r.role);
                    for (const r of requiredRoles) {
                        this._createEntry(oODataModel, "/ProjectRoles", {
                            project_ID: sProjectId,
                            role: r.role || "",
                            count: parseInt(r.count, 10) || 1
                        });
                    }
                }

                const oTicketImportMappingDraft = newProj.ticketImportMapping || {};
                if (this._TICKET_IMPORT_FIELDS.some((oField) => !!oTicketImportMappingDraft[oField.key])) {
                    this._saveTicketImportMapping(oODataModel, sProjectId, oTicketImportMappingDraft);
                }

                await oODataModel.submitBatch(BATCH_GROUP);
                this.byId("CreateProjectDialog").close();
                MessageToast.show(editId ? "Project Updated" : "Project Saved");
                await this._loadBackendData();

                // Auto-import template tasks into WBS
                if (!editId && newProj.templateId) {
                    // New project: import template tasks
                    await this._autoImportTemplateToWBS(sProjectId, newProj.templateId, newProj.startDate, false);
                } else if (editId) {
                    // Edit: check if template changed
                    const sOldTemplateId = oModel.getProperty("/editingOriginalTemplateId") || "";
                    const sNewTemplateId = newProj.templateId || "";
                    if (sNewTemplateId !== sOldTemplateId) {
                        // Template changed — delete old WBS tasks and import new ones
                        await this._autoImportTemplateToWBS(sProjectId, sNewTemplateId, newProj.startDate, true);
                    }
                }
            } catch (e) {
                MessageToast.show(editId ? "Failed to update project" : "Failed to create project");
                // eslint-disable-next-line no-console
                console.error(e);
            }
        },

        _loadProjectRolesForProject: async function (oODataModel, sProjectId) {
            const oListBinding = oODataModel.bindList("/ProjectRoles");
            const aContexts = await oListBinding.requestContexts(0, 500);
            return aContexts.filter(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o.project_ID === sProjectId;
            });
        },

        _loadTicketAssignmentsForTicket: async function (oODataModel, sTicketId) {
            const oListBinding = oODataModel.bindList("/TicketAssignments");
            const aContexts = await oListBinding.requestContexts(0, 500);
            return aContexts.filter(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o.ticket_ID === sTicketId;
            });
        },

        _generateUuid: function () {
            if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
            return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
                const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
                return v.toString(16);
            });
        },

        // ============================================================================
        // SECTION 7. Templates CRUD & CSV Template Import
        // ============================================================================
        // --- Template UI Logic ---
        onAddNewTemplate: function () {
            const oModel = this.getView().getModel();
            oModel.setProperty("/uiState/editingTemplatePath", null);
            oModel.setProperty("/uiState/editingTemplateId", null);
            oModel.setProperty("/uiState/newTemplateName", "New Custom Template");
            oModel.setProperty("/uiState/editingTemplatePhases", []);
            oModel.setProperty("/uiState/showNewTemplate", true);
        },

        onEditTemplate: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            if (!oContext) return;
            const oTemplate = oContext.getObject();
            const sPath = oContext.getPath();

            this.getView().getModel().setProperty("/uiState/editingTemplatePath", sPath);
            this.getView().getModel().setProperty("/uiState/editingTemplateId", oTemplate.id);
            this.getView().getModel().setProperty("/uiState/newTemplateName", oTemplate.name);
            this.getView().getModel().setProperty("/uiState/editingTemplatePhases", JSON.parse(JSON.stringify(oTemplate.phases || [])));
            this.getView().getModel().setProperty("/uiState/showNewTemplate", true);
        },

        onSaveTemplate: async function () {
            const oModel = this.getView().getModel();
            const sName = oModel.getProperty("/uiState/newTemplateName") || "Untitled Template";
            const sEditPath = oModel.getProperty("/uiState/editingTemplatePath");
            const aPhases = oModel.getProperty("/uiState/editingTemplatePhases") || [];
            const oODataModel = this._getODataModel();

            try {
                if (sEditPath) {
                    // --- Editing existing template ---
                    const oTemplate = oModel.getProperty(sEditPath);
                    const sTemplateId = oTemplate.id;

                    // Update template name
                    const oTplCtx = oODataModel.bindContext("/Templates('" + encodeURIComponent(sTemplateId) + "')").getBoundContext();
                    oTplCtx.setProperty("name", sName);

                    // Delete existing phases and tasks
                    const aExistingPhases = await this._loadTemplatePhasesForTemplate(oODataModel, sTemplateId);
                    for (const oPhaseCtx of aExistingPhases) {
                        const phaseObj = oPhaseCtx.getObject ? oPhaseCtx.getObject() : {};
                        // Delete tasks belonging to this phase
                        const aExistingTasks = await this._loadTemplateTasksForPhase(oODataModel, phaseObj.ID);
                        for (const oTaskCtx of aExistingTasks) {
                            if (oTaskCtx.delete) oTaskCtx.delete(BATCH_GROUP);
                        }
                        if (oPhaseCtx.delete) oPhaseCtx.delete(BATCH_GROUP);
                    }

                    // Re-create phases and tasks
                    aPhases.forEach((phase, pIdx) => {
                        const oPhaseCtx = this._createEntry(oODataModel, "/TemplatePhases", {
                            template_ID: sTemplateId,
                            name: phase.name,
                            sequence: pIdx + 1
                        });
                        // We need to submit phases first to get IDs, so we use a simpler approach:
                        // Create tasks referencing phase via a temporary approach
                    });

                    await oODataModel.submitBatch(BATCH_GROUP);

                    // Now load the newly created phases to get their IDs, then create tasks
                    const aNewPhaseCtxs = await this._loadTemplatePhasesForTemplate(oODataModel, sTemplateId);
                    const sortedNewPhases = aNewPhaseCtxs.map(c => c.getObject()).sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

                    for (let pIdx = 0; pIdx < aPhases.length && pIdx < sortedNewPhases.length; pIdx++) {
                        const phase = aPhases[pIdx];
                        const backendPhase = sortedNewPhases[pIdx];
                        if (phase.tasks) {
                            phase.tasks.forEach((task, tIdx) => {
                                this._createEntry(oODataModel, "/TemplateTasks", {
                                    phase_ID: backendPhase.ID,
                                    name: task.name,
                                    role: task.role || '',
                                    defaultHours: parseInt(task.defaultHours) || 8,
                                    sequence: tIdx + 1
                                });
                            });
                        }
                    }

                    await oODataModel.submitBatch(BATCH_GROUP);
                    MessageToast.show("Template Updated successfully");
                } else {
                    // --- Creating new template ---
                    const sNewId = "TPL_" + Date.now();
                    this._createEntry(oODataModel, "/Templates", {
                        ID: sNewId,
                        name: sName
                    });
                    await oODataModel.submitBatch(BATCH_GROUP);

                    // Create phases
                    aPhases.forEach((phase, pIdx) => {
                        this._createEntry(oODataModel, "/TemplatePhases", {
                            template_ID: sNewId,
                            name: phase.name,
                            sequence: pIdx + 1
                        });
                    });
                    await oODataModel.submitBatch(BATCH_GROUP);

                    // Load phases to get their IDs, then create tasks
                    const aNewPhaseCtxs = await this._loadTemplatePhasesForTemplate(oODataModel, sNewId);
                    const sortedNewPhases = aNewPhaseCtxs.map(c => c.getObject()).sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

                    for (let pIdx = 0; pIdx < aPhases.length && pIdx < sortedNewPhases.length; pIdx++) {
                        const phase = aPhases[pIdx];
                        const backendPhase = sortedNewPhases[pIdx];
                        if (phase.tasks) {
                            phase.tasks.forEach((task, tIdx) => {
                                this._createEntry(oODataModel, "/TemplateTasks", {
                                    phase_ID: backendPhase.ID,
                                    name: task.name,
                                    role: task.role || '',
                                    defaultHours: parseInt(task.defaultHours) || 8,
                                    sequence: tIdx + 1
                                });
                            });
                        }
                    }

                    await oODataModel.submitBatch(BATCH_GROUP);
                    MessageToast.show("Template Saved successfully");
                }

                oModel.setProperty("/uiState/editingTemplatePath", null);
                oModel.setProperty("/uiState/showNewTemplate", false);
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show("Failed to save template");
                console.error("Error saving template", e);
            }
        },

        onDeleteTemplate: function () {
            const oModel = this.getView().getModel();
            const sEditPath = oModel.getProperty("/uiState/editingTemplatePath");
            if (!sEditPath) return;

            const oTemplate = oModel.getProperty(sEditPath);
            if (!oTemplate || !oTemplate.id) return;

            oModel.setProperty("/pendingDeleteTemplateName", oTemplate.name || "this template");

            const oView = this.getView();
            if (!this._pDeleteTemplateConfirmDialog) {
                this._pDeleteTemplateConfirmDialog = this.loadFragment({
                    name: "projectmanagement.view.fragments.DeleteTemplateConfirmation"
                }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this._pDeleteTemplateConfirmDialog.then(function (oDialog) {
                oDialog.open();
            });
        },

        onDeleteTemplateConfirm: async function () {
            if (this._pDeleteTemplateConfirmDialog) {
                this._pDeleteTemplateConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }

            const oModel = this.getView().getModel();
            const sEditPath = oModel.getProperty("/uiState/editingTemplatePath");
            if (!sEditPath) return;

            const oTemplate = oModel.getProperty(sEditPath);
            if (!oTemplate || !oTemplate.id) return;

            const oODataModel = this._getODataModel();
            const sTemplateId = oTemplate.id;

            try {
                // Delete all tasks and phases belonging to this template
                const aPhaseCtxs = await this._loadTemplatePhasesForTemplate(oODataModel, sTemplateId);
                for (const oPhaseCtx of aPhaseCtxs) {
                    const phaseObj = oPhaseCtx.getObject ? oPhaseCtx.getObject() : {};
                    const aTaskCtxs = await this._loadTemplateTasksForPhase(oODataModel, phaseObj.ID);
                    for (const oTaskCtx of aTaskCtxs) {
                        if (oTaskCtx.delete) oTaskCtx.delete(BATCH_GROUP);
                    }
                    if (oPhaseCtx.delete) oPhaseCtx.delete(BATCH_GROUP);
                }

                // Delete the template itself
                const oTplBinding = oODataModel.bindList("/Templates");
                const aTplCtxs = await oTplBinding.requestContexts(0, 500);
                const oTplCtx = aTplCtxs.find(c => {
                    const o = c.getObject ? c.getObject() : {};
                    return o.ID === sTemplateId;
                });
                if (oTplCtx && oTplCtx.delete) {
                    oTplCtx.delete(BATCH_GROUP);
                }

                await oODataModel.submitBatch(BATCH_GROUP);
                MessageToast.show("Template deleted");
                oModel.setProperty("/uiState/editingTemplatePath", null);
                oModel.setProperty("/uiState/showNewTemplate", false);
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show("Failed to delete template");
                console.error("Error deleting template", e);
            }
        },

        onDeleteTemplateCancel: function () {
            if (this._pDeleteTemplateConfirmDialog) {
                this._pDeleteTemplateConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }
        },

        _loadTemplatePhasesForTemplate: async function (oODataModel, sTemplateId) {
            const oListBinding = oODataModel.bindList("/TemplatePhases");
            const aContexts = await oListBinding.requestContexts(0, 500);
            return aContexts.filter(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o.template_ID === sTemplateId;
            });
        },

        _loadTemplateTasksForPhase: async function (oODataModel, sPhaseId) {
            const oListBinding = oODataModel.bindList("/TemplateTasks");
            const aContexts = await oListBinding.requestContexts(0, 500);
            return aContexts.filter(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o.phase_ID === sPhaseId;
            });
        },

        onAddTemplatePhase: function () {
            const oModel = this.getView().getModel();
            const aPhases = oModel.getProperty("/uiState/editingTemplatePhases") || [];
            aPhases.push({ id: "ph_" + Date.now(), name: "New Phase", tasks: [] });
            oModel.setProperty("/uiState/editingTemplatePhases", aPhases);
        },

        onRemovePhaseFromTemplate: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const path = oContext.getPath();
            const idx = parseInt(path.split("/").pop());
            const oModel = this.getView().getModel();
            const aPhases = oModel.getProperty("/uiState/editingTemplatePhases");
            aPhases.splice(idx, 1);
            oModel.setProperty("/uiState/editingTemplatePhases", aPhases);
        },

        onAddTaskToPhase: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const path = oContext.getPath();
            const oModel = this.getView().getModel();
            const oPhase = oModel.getProperty(path);
            oPhase.tasks = oPhase.tasks || [];
            oPhase.tasks.push({ id: "tk_" + Date.now(), name: "New Task", role: "", defaultHours: 8 });
            oModel.setProperty(path, oPhase);
        },

        onRemoveTaskFromPhase: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const taskPath = oContext.getPath();
            const parts = taskPath.split("/");
            const taskIdx = parseInt(parts.pop());
            parts.pop(); // remove 'tasks'
            const phasePath = parts.join("/");

            const oModel = this.getView().getModel();
            const oPhase = oModel.getProperty(phasePath);
            oPhase.tasks.splice(taskIdx, 1);
            oModel.setProperty(phasePath, oPhase);
        },

        parseCSV: function (text) {
            const lines = text.split('\n').filter(l => l.trim() !== '');
            if (lines.length < 2) return [];
            const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
            return lines.slice(1).map(line => {
                const values = line.split(',').map(v => v.trim());
                const obj = {};
                headers.forEach((h, i) => obj[h] = values[i] || '');
                return obj;
            });
        },

        handleTemplateImport: function (oEvent) {
            const file = oEvent.getParameter("files")[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (e) => {
                const text = e.target.result;
                const parsedData = this.parseCSV(text);

                if (parsedData.length === 0) {
                    MessageToast.show("CSV is empty or invalid format.");
                    return;
                }

                const phasesMap = new Map();
                parsedData.forEach((row) => {
                    const phaseName = row.phase || 'Imported Phase';
                    const taskName = row.task || row['task name'] || 'Imported Task';
                    const role = row.role || '';
                    const hoursStr = row.hours || row['default hours'] || row['hrs'];
                    const hours = parseInt(hoursStr) || 8;

                    if (!phasesMap.has(phaseName)) {
                        phasesMap.set(phaseName, []);
                    }
                    phasesMap.get(phaseName).push({
                        name: taskName,
                        role: role,
                        defaultHours: hours
                    });
                });

                const oODataModel = this._getODataModel();
                const sNewId = "TPL_" + Date.now();

                try {
                    // Create template
                    this._createEntry(oODataModel, "/Templates", {
                        ID: sNewId,
                        name: file.name.replace('.csv', '') || 'Imported Template'
                    });
                    await oODataModel.submitBatch(BATCH_GROUP);

                    // Create phases
                    const phaseEntries = Array.from(phasesMap.entries());
                    phaseEntries.forEach(([name], pIdx) => {
                        this._createEntry(oODataModel, "/TemplatePhases", {
                            template_ID: sNewId,
                            name: name,
                            sequence: pIdx + 1
                        });
                    });
                    await oODataModel.submitBatch(BATCH_GROUP);

                    // Load phases to get IDs, then create tasks
                    const aNewPhaseCtxs = await this._loadTemplatePhasesForTemplate(oODataModel, sNewId);
                    const sortedPhases = aNewPhaseCtxs.map(c => c.getObject()).sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

                    for (let pIdx = 0; pIdx < phaseEntries.length && pIdx < sortedPhases.length; pIdx++) {
                        const tasks = phaseEntries[pIdx][1];
                        const backendPhase = sortedPhases[pIdx];
                        tasks.forEach((task, tIdx) => {
                            this._createEntry(oODataModel, "/TemplateTasks", {
                                phase_ID: backendPhase.ID,
                                name: task.name,
                                role: task.role || '',
                                defaultHours: task.defaultHours || 8,
                                sequence: tIdx + 1
                            });
                        });
                    }

                    await oODataModel.submitBatch(BATCH_GROUP);
                    MessageToast.show("Template imported successfully.");
                    await this._loadBackendData();
                } catch (err) {
                    MessageToast.show("Failed to import template.");
                    console.error("Error importing template", err);
                }
            };
            reader.readAsText(file);
        },

        // ============================================================================
        // SECTION 8. Project Deletion
        // ============================================================================
        onDeleteProject: function (oEvent) {
            let oItem = oEvent.getSource();
            while (oItem && !oItem.getBindingContext) {
                oItem = oItem.getParent();
            }

            if (!oItem || !oItem.getBindingContext()) {
                MessageToast.show("Could not determine project to delete");
                return;
            }
            const oObj = oItem.getBindingContext().getObject();
            const sId = (oObj.id || oObj.ID || "").toString().trim();
            if (!sId) {
                MessageToast.show("Project ID not found");
                return;
            }

            // Store the project ID so the confirm handler can access it
            this._pendingDeleteProjectId = sId;

            const oView = this.getView();
            if (!this._pDeleteConfirmDialog) {
                this._pDeleteConfirmDialog = this.loadFragment({
                    name: "projectmanagement.view.fragments.DeleteConfirmation"
                }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this._pDeleteConfirmDialog.then(function (oDialog) {
                oDialog.open();
            });
        },

        onDeleteProjectConfirm: async function () {
            // Close the dialog first
            this._pDeleteConfirmDialog.then(function (oDialog) {
                oDialog.close();
            });

            const sId = this._pendingDeleteProjectId;
            if (!sId) return;
            this._pendingDeleteProjectId = null;

            const oODataModel = this._getODataModel();
            try {
                // Delete associated Allocations
                const allocBinding = oODataModel.bindList("/Allocations");
                const allocContexts = await allocBinding.requestContexts(0, 1000);
                allocContexts.forEach(c => {
                    const o = c.getObject ? c.getObject() : {};
                    if (o.project_ID === sId && c.delete) {
                        c.delete(BATCH_GROUP);
                    }
                });

                // Delete associated WBSTasks
                const wbsBinding = oODataModel.bindList("/WBSTasks");
                const wbsContexts = await wbsBinding.requestContexts(0, 1000);
                wbsContexts.forEach(c => {
                    const o = c.getObject ? c.getObject() : {};
                    if (o.project_ID === sId && c.delete) {
                        c.delete(BATCH_GROUP);
                    }
                });

                // Delete associated ProjectRoles
                const roleBinding = oODataModel.bindList("/ProjectRoles");
                const roleContexts = await roleBinding.requestContexts(0, 1000);
                roleContexts.forEach(c => {
                    const o = c.getObject ? c.getObject() : {};
                    if (o.project_ID === sId && c.delete) {
                        c.delete(BATCH_GROUP);
                    }
                });

                const oListBinding = oODataModel.bindList("/Projects");
                const aContexts = await oListBinding.requestContexts(0, 500);
                const oCtx = aContexts.find(function (c) {
                    const o = c.getObject ? c.getObject() : {};
                    return (o.ID || o.id) === sId;
                });
                if (!oCtx) {
                    MessageToast.show("Project not found in service");
                    return;
                }
                if (oCtx.delete) {
                    oCtx.delete(BATCH_GROUP);
                } else {
                    MessageToast.show("Delete not supported");
                    return;
                }
                await oODataModel.submitBatch(BATCH_GROUP);

                // Remove the deleted project's persisted template association/task map so a
                // future project reusing this ID doesn't inherit stale template state
                try {
                    const mProjectTemplateMap = JSON.parse(localStorage.getItem("projectTemplateMap") || "{}");
                    if (sId in mProjectTemplateMap) {
                        delete mProjectTemplateMap[sId];
                        localStorage.setItem("projectTemplateMap", JSON.stringify(mProjectTemplateMap));
                    }
                    const mProjectTemplateTasks = JSON.parse(localStorage.getItem("projectTemplateTasks") || "{}");
                    if (sId in mProjectTemplateTasks) {
                        delete mProjectTemplateTasks[sId];
                        localStorage.setItem("projectTemplateTasks", JSON.stringify(mProjectTemplateTasks));
                    }
                } catch (ignore) { }

                // Clear UI state if the deleted project was active in WBS or Timeline
                const oModel = this.getView().getModel();
                if (oModel.getProperty("/wbsSelectedProjectId") === sId) {
                    oModel.setProperty("/wbsSelectedProjectId", "");
                    oModel.setProperty("/wbsTasksForSelectedProject", []);
                }
                if (oModel.getProperty("/timelineSelectedProjectId") === sId) {
                    oModel.setProperty("/timelineSelectedProjectId", "");
                }

                // Immediately remove from local model so the table updates instantly
                const aProjects = oModel.getProperty("/projects") || [];
                const updatedProjects = aProjects.filter(p => p.id !== sId);
                oModel.setProperty("/projects", updatedProjects);
                this._calculateAnalytics(); // Refresh the enrichedProjects list for the table

                MessageToast.show("Project Deleted");
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show("Failed to delete project");
                // eslint-disable-next-line no-console
                console.error(e);
            }
        },

        onDeleteProjectCancel: function () {
            this._pendingDeleteProjectId = null;
            this._pDeleteConfirmDialog.then(function (oDialog) {
                oDialog.close();
            });
        },

        // ============================================================================
        // SECTION 9. Resources CRUD & Price Profile Calculation
        // ============================================================================
        onAddResource: function () {
            const oModel = this.getView().getModel();
            const aResources = oModel.getProperty("/resources") || [];
            let maxId = 0;
            aResources.forEach(r => {
                const sId = (r.id || r.ID || "").toString();
                const numStr = sId.replace(/\D/g, "");
                if (numStr) {
                    const num = parseInt(numStr, 10);
                    if (num > maxId) maxId = num;
                }
            });
            const newId = `R${String(maxId + 1).padStart(3, '0')}`;
            oModel.setProperty("/editingResourceId", null);
            oModel.setProperty("/newResource", { id: newId, name: "", type: "Full Time", roles: [], salary: null, officeCost: null, overheadCost: null, hourlyRate: 0 });
            this._openDialog("CreateResource");
        },

        onEditResource: function (oEvent) {
            const oItem = oEvent.getSource().getBindingContext().getObject();
            const oModel = this.getView().getModel();
            const itemCopy = JSON.parse(JSON.stringify(oItem));
            oModel.setProperty("/editingResourceId", itemCopy.id);
            oModel.setProperty("/newResource", itemCopy);
            this._openDialog("CreateResource");
        },

        onResTypeChange: function () {
            const oModel = this.getView().getModel();
            if (oModel.getProperty("/newResource/type") === "Contract") {
                oModel.setProperty("/newResource/officeCost", 0);
                oModel.setProperty("/newResource/overheadCost", 0);
            }
            this.onCalcHourlyRate();
        },

        onCalcHourlyRate: function () {
            const oModel = this.getView().getModel();
            const res = oModel.getProperty("/newResource");
            const total = (parseFloat(res.salary) || 0) + (parseFloat(res.officeCost) || 0) + (parseFloat(res.overheadCost) || 0);
            oModel.setProperty("/newResource/hourlyRate", total > 0 ? Math.round(total / 2080) : 0);
        },


        onSaveResource: async function () {
            const oModel = this.getView().getModel();
            const newRes = oModel.getProperty("/newResource");
            const editId = oModel.getProperty("/editingResourceId");

            if (!newRes.name || !newRes.roles || newRes.roles.length === 0) {
                MessageToast.show("Please fill required fields (Name, Roles)");
                return;
            }

            const oODataModel = this._getODataModel();
            const sResId = (newRes.id || "").toString().trim();
            const sPathResource = "/Resources('" + encodeURIComponent(sResId) + "')";

            try {
                if (editId) {
                    const oCtx = oODataModel.bindContext(sPathResource).getBoundContext();
                    oCtx.setProperty("name", newRes.name);
                    oCtx.setProperty("type", newRes.type || "Full Time");
                    oCtx.setProperty("salary", parseFloat(newRes.salary) || 0);
                    oCtx.setProperty("officeCost", parseFloat(newRes.officeCost) || 0);
                    oCtx.setProperty("overheadCost", parseFloat(newRes.overheadCost) || 0);
                    oCtx.setProperty("hourlyRate", parseFloat(newRes.hourlyRate) || 0);

                    const aExistingRoles = await this._loadResourceRolesForResource(oODataModel, sResId);
                    for (const oRoleCtx of aExistingRoles) {
                        if (oRoleCtx.delete) {
                            oRoleCtx.delete(BATCH_GROUP);
                        }
                    }
                    const roles = (newRes.roles || []);
                    for (const role of roles) {
                        if (role) {
                            this._createEntry(oODataModel, "/ResourceRoles", {
                                resource_ID: sResId,
                                role: typeof role === "string" ? role : (role.role || "")
                            });
                        }
                    }
                } else {
                    this._createEntry(oODataModel, "/Resources", {
                        ID: sResId,
                        name: newRes.name,
                        type: newRes.type || "Full Time",
                        salary: parseFloat(newRes.salary) || 0,
                        officeCost: parseFloat(newRes.officeCost) || 0,
                        overheadCost: parseFloat(newRes.overheadCost) || 0,
                        hourlyRate: parseFloat(newRes.hourlyRate) || 0
                    });
                    const roles = (newRes.roles || []);
                    for (const role of roles) {
                        if (role) {
                            this._createEntry(oODataModel, "/ResourceRoles", {
                                resource_ID: sResId,
                                role: typeof role === "string" ? role : (role.role || "")
                            });
                        }
                    }
                }

                await oODataModel.submitBatch(BATCH_GROUP);
                this.byId("CreateResourceDialog").close();
                MessageToast.show(editId ? "Resource Updated" : "Resource Saved");
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show(editId ? "Failed to update resource" : "Failed to create resource");
                // eslint-disable-next-line no-console
                console.error(e);
            }
        },

        _loadResourceRolesForResource: async function (oODataModel, sResourceId) {
            const oListBinding = oODataModel.bindList("/ResourceRoles");
            const aContexts = await oListBinding.requestContexts(0, 500);
            return aContexts.filter(function (oCtx) {
                const o = oCtx.getObject ? oCtx.getObject() : {};
                return o.resource_ID === sResourceId;
            });
        },

        onDeleteResource: function (oEvent) {
            let oItem = oEvent.getSource();
            while (oItem && !oItem.getBindingContext) {
                oItem = oItem.getParent();
            }

            if (!oItem || !oItem.getBindingContext()) {
                MessageToast.show("Could not determine resource to delete");
                return;
            }
            const oObj = oItem.getBindingContext().getObject();
            const sId = (oObj.id || oObj.ID || "").toString().trim();
            if (!sId) {
                MessageToast.show("Resource ID not found");
                return;
            }

            const sName = oObj.name || "this resource";

            // Store details for the confirm handler
            this._pendingDeleteResourceId = sId;
            this.getView().getModel().setProperty("/pendingDeleteResourceName", sName);

            const oView = this.getView();
            if (!this._pDeleteResConfirmDialog) {
                this._pDeleteResConfirmDialog = this.loadFragment({
                    name: "projectmanagement.view.fragments.DeleteResourceConfirmation"
                }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this._pDeleteResConfirmDialog.then(function (oDialog) {
                oDialog.open();
            });
        },

        onDeleteResourceConfirm: async function () {
            // Close the dialog first
            if (this._pDeleteResConfirmDialog) {
                this._pDeleteResConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }

            const sId = this._pendingDeleteResourceId;
            if (!sId) return;
            this._pendingDeleteResourceId = null;

            const oODataModel = this._getODataModel();
            try {
                const oListBinding = oODataModel.bindList("/Resources");
                const aContexts = await oListBinding.requestContexts(0, 500);
                const oCtx = aContexts.find(function (c) {
                    const o = c.getObject ? c.getObject() : {};
                    return (o.ID || o.id) === sId;
                });

                if (!oCtx) {
                    MessageToast.show("Resource not found in service");
                    return;
                }

                if (oCtx.delete) {
                    oCtx.delete(BATCH_GROUP);
                } else {
                    MessageToast.show("Delete not supported");
                    return;
                }

                await oODataModel.submitBatch(BATCH_GROUP);
                MessageToast.show("Resource Deleted");
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show("Failed to delete resource");
                // eslint-disable-next-line no-console
                console.error(e);
            }
        },

        onDeleteResourceCancel: function () {
            this._pendingDeleteResourceId = null;
            if (this._pDeleteResConfirmDialog) {
                this._pDeleteResConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }
        },

        // ============================================================================
        // SECTION 10. Resource Allocations CRUD
        // ============================================================================
        onAddAllocation: function () {
            this.getView().getModel().setProperty("/newAllocation", { projectId: "" });
            this.getView().getModel().setProperty("/newAllocationSlots", []);
            this.getView().getModel().setProperty("/selectedProjectCapacity", 0);
            this._openDialog("CreateAllocation");
        },

        onAllocProjectChange: function (oEvent) {
            const oSource = oEvent.getSource();
            const oSelectedItem = oEvent.getParameter("selectedItem");

            // Be defensive: fall back to selectedKey if selectedItem is not available
            const projectId = oSelectedItem ? oSelectedItem.getKey() : oSource.getSelectedKey();

            const oModel = this.getView().getModel();
            const proj = oModel.getProperty("/projects").find(p => p.id === projectId);

            // Store the selected project on the view model so onSaveAllocation can read it
            oModel.setProperty("/newAllocation/projectId", projectId);

            if (!projectId) {
                // eslint-disable-next-line no-console
                console.error("onAllocProjectChange: No projectId resolved from ComboBox", {
                    selectedItem: oSelectedItem,
                    selectedKey: oSource.getSelectedKey()
                });
                return;
            }

            if (!proj) {
                // eslint-disable-next-line no-console
                console.error("onAllocProjectChange: Project not found for id", projectId, "Projects:", oModel.getProperty("/projects"));
                return;
            }
            const existingAllocs = oModel.getProperty("/allocations").filter(a => a.projectId === projectId);

            oModel.setProperty("/selectedProjectCapacity", this.getWorkingHours(proj.startDate, proj.endDate));
            oModel.setProperty("/selectedProjectStartDate", proj.startDate);
            oModel.setProperty("/selectedProjectEndDate", proj.endDate);

            const slots = [];
            const fulfilledRoles = {};

            existingAllocs.forEach((alloc, idx) => {
                const isCustom = !proj.requiredRoles.some(req => req.role === alloc.role);
                slots.push({ id: `slot_ext_${idx}`, role: alloc.role || '', resourceId: alloc.resourceId, hours: alloc.hours, customRole: isCustom });
                if (alloc.role && !isCustom) fulfilledRoles[alloc.role] = (fulfilledRoles[alloc.role] || 0) + 1;
            });

            if (proj.requiredRoles) {
                proj.requiredRoles.forEach((req, idx) => {
                    const remaining = req.count - (fulfilledRoles[req.role] || 0);
                    for (let i = 0; i < remaining; i++) {
                        slots.push({ id: `slot_req_${idx}_${i}`, role: req.role, resourceId: "", hours: null, customRole: false });
                    }
                });
            }

            if (slots.length === 0) slots.push({ id: "slot_custom_0", role: "", resourceId: "", hours: null, customRole: true });
            oModel.setProperty("/newAllocationSlots", slots);
        },

        onAddAllocSlot: function () {
            const slots = this.getView().getModel().getProperty("/newAllocationSlots");
            slots.push({ id: `slot_custom_${Date.now()}`, role: "", resourceId: "", hours: null, customRole: true });
            this.getView().getModel().setProperty("/newAllocationSlots", slots);
        },

        onRemoveAllocSlot: function (oEvent) {
            const path = oEvent.getSource().getBindingContext().getPath();
            const idx = parseInt(path.split("/").pop());
            const slots = this.getView().getModel().getProperty("/newAllocationSlots");
            slots.splice(idx, 1);
            this.getView().getModel().setProperty("/newAllocationSlots", slots);
        },

        onSaveAllocation: async function () {
            if (this._isSavingAllocation) return;
            this._isSavingAllocation = true;

            const oModel = this.getView().getModel();

            try {
                const projectId = oModel.getProperty("/newAllocation/projectId");
                const slots = oModel.getProperty("/newAllocationSlots");

                // 1) Must have a project
                if (!projectId) {
                    // eslint-disable-next-line no-console
                    console.error("onSaveAllocation: No projectId set on /newAllocation", oModel.getProperty("/newAllocation"));
                    MessageToast.show("Please select a project");
                    this._isSavingAllocation = false;
                    return;
                }

                // 2) Must have at least one slot row
                if (!Array.isArray(slots) || !slots.length) {
                    // eslint-disable-next-line no-console
                    console.error("onSaveAllocation: No allocation slots available", slots);
                    MessageToast.show("Please assign at least one resource with hours");
                    this._isSavingAllocation = false;
                    return;
                }

                // 3) Each saved row must have a resource + hours > 0
                const validSlots = slots.filter(s => s.resourceId && parseInt(s.hours, 10) > 0);
                if (!validSlots.length) {
                    // eslint-disable-next-line no-console
                    console.error("onSaveAllocation: No valid slots (need resourceId and hours > 0). Current slots:", slots);
                    MessageToast.show("Please assign at least one resource with hours");
                    this._isSavingAllocation = false;
                    return;
                }

                const oODataModel = this._getODataModel();
                const sProjectId = String(projectId).trim();

                // 4) Delete existing allocations for this project (in backend)
                const oAllocListBinding = oODataModel.bindList("/Allocations");
                const aAllocContexts = await oAllocListBinding.requestContexts(0, 500);
                const aExistingForProject = aAllocContexts.filter(function (c) {
                    const o = c.getObject ? c.getObject() : {};
                    return (o.project_ID || o.projectId) === sProjectId;
                });

                for (const oCtx of aExistingForProject) {
                    if (oCtx.delete) {
                        oCtx.delete(BATCH_GROUP);
                    }
                }

                // 5) Create new allocations from the current slots (in backend)
                for (const s of validSlots) {
                    this._createEntry(oODataModel, "/Allocations", {
                        project_ID: sProjectId,
                        resource_ID: String(s.resourceId).trim(),
                        role: (s.role || "").toString(),
                        hours: parseInt(s.hours, 10) || 0
                    });
                }

                // 6) Submit the batch, close dialog, and reload data
                await oODataModel.submitBatch(BATCH_GROUP);
                this.byId("CreateAllocationDialog").close();
                MessageToast.show("Allocations Updated");
                await this._loadBackendData();

            } catch (e) {
                MessageToast.show("Failed to save allocations");
                // eslint-disable-next-line no-console
                console.error("Error in onSaveAllocation", e);
            } finally {
                this._isSavingAllocation = false;
            }
        },

        // ============================================================================
        // SECTION 11. Project WBS Scheduling, CRUD & Excel/CSV Import
        // ============================================================================
        // --- WBS Logic ---
        onWbsProjectChange: function () {
            this._computeWbsTasks();
            this._computeTimelineData();
        },

        _computeWbsTasks: function () {
            const oModel = this.getView().getModel();
            const pid = oModel.getProperty("/wbsSelectedProjectId");
            const allTasks = oModel.getProperty("/wbsTasks") || [];

            const filteredTasks = allTasks.filter(t => t.projectId === pid)
                .sort((a, b) => {
                    const phaseA = a.phaseName || "";
                    const phaseB = b.phaseName || "";
                    // Group by exact phase name alphabetically
                    if (phaseA < phaseB) return -1;
                    if (phaseA > phaseB) return 1;
                    // Secondary sort by sequence integer
                    return (a.sequence || 0) - (b.sequence || 0);
                }).map((t, idx) => {
                    t.index = idx + 1;
                    t.startDateEdit = t.startDate ? t.startDate.slice(0, 10) : "";
                    t.endDateEdit = t.endDate ? t.endDate.slice(0, 10) : "";
                    return t;
                });
            oModel.setProperty("/wbsTasksForSelectedProject", filteredTasks);
        },

        calculateEndDate: function (startDateStr, hours) {
            if (!startDateStr || !hours || hours <= 0) return startDateStr;
            const sDate = new Date(startDateStr + 'T00:00:00');
            if (isNaN(sDate.getTime())) return startDateStr;

            const daysNeeded = Math.ceil(hours / 8);
            let currentDays = 0;
            const date = new Date(sDate.getTime());

            if (date.getDay() !== 0 && date.getDay() !== 6) {
                currentDays = 1;
            }

            while (currentDays < daysNeeded) {
                date.setDate(date.getDate() + 1);
                if (date.getDay() !== 0 && date.getDay() !== 6) {
                    currentDays++;
                }
            }

            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        },

        getNextWorkingDay: function (dateStr) {
            if (!dateStr) return '';
            const date = new Date(dateStr + 'T00:00:00');
            if (isNaN(date.getTime())) return '';

            date.setDate(date.getDate() + 1);
            while (date.getDay() === 0 || date.getDay() === 6) {
                date.setDate(date.getDate() + 1);
            }
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        },

        onAddWbsTask: async function () {
            const oModel = this.getView().getModel();
            const projId = oModel.getProperty("/wbsSelectedProjectId");
            if (!projId) return;

            const projects = oModel.getProperty("/projects") || [];
            const p = projects.find(x => x.id === projId);
            const defaultHours = 8;
            const endDate = p && p.startDate ? this.calculateEndDate(p.startDate, defaultHours) : (p ? p.endDate : '');

            const oODataModel = this._getODataModel();
            try {
                this._createEntry(oODataModel, "/WBSTasks", {
                    project_ID: projId,
                    phaseName: 'New Phase',
                    name: 'New Task',
                    role: '',
                    resource_ID: null,
                    hours: defaultHours,
                    startDate: this._formatDateForOData(p ? p.startDate : null),
                    endDate: this._formatDateForOData(endDate),
                    status: 'Not Started',
                    sequence: (oModel.getProperty("/wbsTasks") || []).filter(t => t.projectId === projId).length + 1,
                    predecessor_ID: null
                });
                await oODataModel.submitBatch(BATCH_GROUP);
                await this._loadBackendData();
                MessageToast.show("Task added");
            } catch (e) {
                MessageToast.show("Failed to add WBS task");
                console.error("Error adding WBS task", e);
            }
        },

        onDeleteAllWbsTasks: function () {
            const oModel = this.getView().getModel();
            const projId = oModel.getProperty("/wbsSelectedProjectId");

            if (!projId) return;

            sap.m.MessageBox.warning("Are you sure you want to delete ALL tasks for this project? This will permanently wipe them from the database.", {
                title: "Delete All Tasks",
                actions: [sap.m.MessageBox.Action.DELETE, sap.m.MessageBox.Action.CANCEL],
                emphasizedAction: sap.m.MessageBox.Action.CANCEL,
                onClose: async (sAction) => {
                    if (sAction === sap.m.MessageBox.Action.DELETE) {
                        try {
                            const oODataModel = this._getODataModel();
                            const oListBinding = oODataModel.bindList("/WBSTasks");
                            const aContexts = await oListBinding.requestContexts(0, 5000);

                            let count = 0;
                            aContexts.forEach(c => {
                                const obj = c.getObject ? c.getObject() : {};
                                if (obj.project_ID === projId && c.delete) {
                                    c.delete(BATCH_GROUP);
                                    count++;
                                }
                            });

                            if (count > 0) {
                                await oODataModel.submitBatch(BATCH_GROUP);
                                sap.m.MessageToast.show(`Successfully deleted all ${count} tasks`);
                                await this._loadBackendData();
                            } else {
                                sap.m.MessageToast.show("No tasks found to delete for this project");
                            }
                        } catch (e) {
                            console.error("Error deleting all tasks", e);
                            sap.m.MessageToast.show("Failed to clear tasks from database");
                        }
                    }
                }
            });
        },

        onRemoveWbsTask: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            const sId = task.id;
            const sName = task.name || "this task";

            this._pendingDeleteWbsTaskId = sId;
            this.getView().getModel().setProperty("/pendingDeleteWbsTaskName", sName);

            const oView = this.getView();
            if (!this._pDeleteWbsTaskConfirmDialog) {
                this._pDeleteWbsTaskConfirmDialog = this.loadFragment({
                    name: "projectmanagement.view.fragments.DeleteWbsTaskConfirmation"
                }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this._pDeleteWbsTaskConfirmDialog.then(function (oDialog) {
                oDialog.open();
            });
        },

        onDeleteWbsTaskConfirm: async function () {
            if (this._pDeleteWbsTaskConfirmDialog) {
                this._pDeleteWbsTaskConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }

            const taskId = this._pendingDeleteWbsTaskId;
            if (!taskId) return;
            this._pendingDeleteWbsTaskId = null;

            const oODataModel = this._getODataModel();
            try {
                const oListBinding = oODataModel.bindList("/WBSTasks");
                const aContexts = await oListBinding.requestContexts(0, 1000);
                const oTaskCtx = aContexts.find(c => {
                    const o = c.getObject ? c.getObject() : {};
                    return o.ID === taskId;
                });
                if (oTaskCtx && oTaskCtx.delete) {
                    oTaskCtx.delete(BATCH_GROUP);
                }
                await oODataModel.submitBatch(BATCH_GROUP);
                await this._loadBackendData();
                MessageToast.show("Task removed");
            } catch (e) {
                MessageToast.show("Failed to remove WBS task");
                console.error("Error removing WBS task", e);
            }
        },

        onDeleteWbsTaskCancel: function () {
            this._pendingDeleteWbsTaskId = null;
            if (this._pDeleteWbsTaskConfirmDialog) {
                this._pDeleteWbsTaskConfirmDialog.then(function (oDialog) {
                    oDialog.close();
                });
            }
        },

        onUpdateWbsTask: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            this._syncWbsTaskToMain(task);
        },

        onUpdateWbsTaskHours: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            task.hours = parseFloat(task.hours) || 0;
            task.endDate = this.calculateEndDate(task.startDate, task.hours);
            this._syncWbsTaskToMain(task);
            // Cascade to other tasks with the same resource
            if (task.resourceId) {
                this._recalculateResourceSchedule(task.projectId, task.resourceId);
            }
        },

        onUpdateWbsTaskStartDate: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            task.startDate = task.startDateEdit || "";
            task.endDate = this.calculateEndDate(task.startDate, task.hours);
            this._syncWbsTaskToMain(task);
            // Cascade to other tasks with the same resource
            if (task.resourceId) {
                this._recalculateResourceSchedule(task.projectId, task.resourceId);
            }
        },

        onUpdateWbsTaskEndDate: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            task.endDate = task.endDateEdit || "";
            task.hours = this.getWorkingHours(task.startDate, task.endDateEdit);
            this._syncWbsTaskToMain(task);
            // Cascade to other tasks with the same resource
            if (task.resourceId) {
                this._recalculateResourceSchedule(task.projectId, task.resourceId);
            }
        },

        onUpdateWbsTaskPredecessor: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            this._syncWbsTaskToMain(task);
        },

        onUpdateWbsTaskResource: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const task = oContext.getObject();
            const oModel = this.getView().getModel();
            const allTasks = oModel.getProperty("/wbsTasks") || [];

            if (task.resourceId) {
                // Find other tasks with the same resource in the same project
                const otherTasks = allTasks.filter(ot =>
                    ot.projectId === task.projectId &&
                    ot.resourceId === task.resourceId &&
                    ot.id !== task.id &&
                    ot.endDate
                );
                if (otherTasks.length > 0) {
                    const maxEndDate = otherTasks.reduce((max, ot) =>
                        ot.endDate > max ? ot.endDate : max, otherTasks[0].endDate);
                    if (maxEndDate) {
                        const nextStartDate = this.getNextWorkingDay(maxEndDate);
                        if (nextStartDate) {
                            task.startDate = nextStartDate;
                            task.startDateEdit = nextStartDate;
                            task.endDate = this.calculateEndDate(nextStartDate, task.hours);
                            task.endDateEdit = task.endDate;
                        }
                    }
                } else {
                    // Resource has no other tasks in this project; start at project start date
                    const projects = oModel.getProperty("/projects") || [];
                    const p = projects.find(x => x.id === task.projectId);
                    if (p && p.startDate) {
                        task.startDate = p.startDate;
                        task.startDateEdit = p.startDate;
                        task.endDate = this.calculateEndDate(p.startDate, task.hours);
                        task.endDateEdit = task.endDate;
                    }
                }
            }
            this._syncWbsTaskToMain(task);
            if (task.resourceId) {
                this._recalculateResourceSchedule(task.projectId, task.resourceId);
            }
        },

        /**
         * Recalculates dates for all tasks sharing the same resource in a project.
         * Tasks are sorted by start date and chained: each subsequent task starts
         * on the next working day after the previous task ends.
         */
        _recalculateResourceSchedule: function (projectId, resourceId) {
            if (!resourceId) return;
            const oModel = this.getView().getModel();
            const allTasks = oModel.getProperty("/wbsTasks") || [];

            // Get all tasks for this resource in this project
            const resourceTasks = allTasks.filter(t =>
                t.projectId === projectId && t.resourceId === resourceId
            );

            if (resourceTasks.length <= 1) return;

            // Sort by start date (earliest first)
            resourceTasks.sort((a, b) => {
                const aDate = a.startDate || "9999-12-31";
                const bDate = b.startDate || "9999-12-31";
                return aDate.localeCompare(bDate);
            });

            // Chain dates: each subsequent task starts after the previous one ends
            let changed = false;
            for (let i = 1; i < resourceTasks.length; i++) {
                const prevTask = resourceTasks[i - 1];
                const currTask = resourceTasks[i];

                if (prevTask.endDate) {
                    const nextStart = this.getNextWorkingDay(prevTask.endDate);
                    if (nextStart && currTask.startDate !== nextStart) {
                        currTask.startDate = nextStart;
                        currTask.startDateEdit = nextStart;
                        currTask.endDate = this.calculateEndDate(nextStart, currTask.hours || 0);
                        currTask.endDateEdit = currTask.endDate;

                        // Update in allTasks array
                        const idx = allTasks.findIndex(t => t.id === currTask.id);
                        if (idx > -1) {
                            allTasks[idx] = { ...currTask };
                        }
                        // Persist cascaded task to backend
                        this._syncWbsTaskToMain(currTask);
                        changed = true;
                    }
                }
            }

            if (changed) {
                oModel.setProperty("/wbsTasks", allTasks);
                this._computeWbsTasks();
                this._computeTimelineData();
                this._calculateAnalytics();
            }
        },

        _syncWbsTaskToMain: async function (taskData) {
            const oModel = this.getView().getModel();
            const allTasks = oModel.getProperty("/wbsTasks") || [];
            const idx = allTasks.findIndex(t => t.id === taskData.id);
            if (idx > -1) {
                allTasks[idx] = { ...taskData };
                oModel.setProperty("/wbsTasks", allTasks);
                this._computeWbsTasks();
                this._computeTimelineData();
                this._calculateAnalytics();
            }

            // Persist to backend
            const oODataModel = this._getODataModel();
            try {
                const oCtx = oODataModel.bindContext("/WBSTasks(" + taskData.id + ")").getBoundContext();
                oCtx.setProperty("phaseName", taskData.phaseName || '');
                oCtx.setProperty("name", taskData.name || '');
                oCtx.setProperty("role", taskData.role || '');
                oCtx.setProperty("resource_ID", taskData.resourceId || null);
                oCtx.setProperty("hours", parseInt(taskData.hours) || 0);
                oCtx.setProperty("startDate", this._formatDateForOData(taskData.startDate));
                oCtx.setProperty("endDate", this._formatDateForOData(taskData.endDate));
                oCtx.setProperty("predecessor_ID", taskData.predecessor || null);
                await oODataModel.submitBatch(BATCH_GROUP);
            } catch (e) {
                console.error("Error syncing WBS task to backend", e);
            }
        },

        _autoImportTemplateToWBS: async function (sProjectId, sTemplateId, sProjectStartDate, bDeleteExisting) {
            const oModel = this.getView().getModel();
            const oODataModel = this._getODataModel();
            const templateTaskMap = JSON.parse(localStorage.getItem("projectTemplateTasks") || "{}");

            try {
                // Step 1: Delete ONLY old template-originated tasks (not manually added ones)
                if (bDeleteExisting) {
                    const oldTaskIds = templateTaskMap[sProjectId] || [];
                    if (oldTaskIds.length > 0) {
                        const oListBinding = oODataModel.bindList("/WBSTasks");
                        const aContexts = await oListBinding.requestContexts(0, 5000);
                        for (const oCtx of aContexts) {
                            const o = oCtx.getObject ? oCtx.getObject() : {};
                            if (oldTaskIds.includes(o.ID)) {
                                if (oCtx.delete) {
                                    oCtx.delete(BATCH_GROUP);
                                }
                            }
                        }
                        await oODataModel.submitBatch(BATCH_GROUP);
                        await this._loadBackendData();
                    }
                    // Clear old mapping for this project
                    delete templateTaskMap[sProjectId];
                    localStorage.setItem("projectTemplateTasks", JSON.stringify(templateTaskMap));
                }

                // Step 2: If no new template selected, we're done (user cleared the template)
                if (!sTemplateId) {
                    if (bDeleteExisting) {
                        MessageToast.show("Old template tasks removed from WBS");
                    }
                    return;
                }

                // Step 3: Record existing task IDs before import so we can identify new ones after
                const existingTaskIds = (oModel.getProperty("/wbsTasks") || [])
                    .filter(t => t.projectId === sProjectId)
                    .map(t => t.id);

                const tpl = (oModel.getProperty("/templates") || []).find(t => t.id === sTemplateId);
                if (!tpl || !tpl.phases) return;

                const resources = oModel.getProperty("/resources") || [];
                let seq = existingTaskIds.length;

                tpl.phases.forEach(phase => {
                    if (phase.tasks) {
                        phase.tasks.forEach(task => {
                            seq++;
                            const matchedResource = resources.find(r => r.name === task.role);
                            this._createEntry(oODataModel, "/WBSTasks", {
                                project_ID: sProjectId,
                                phaseName: phase.name,
                                name: task.name,
                                role: task.role || '',
                                resource_ID: matchedResource ? matchedResource.id : null,
                                hours: task.defaultHours || 8,
                                startDate: this._formatDateForOData(sProjectStartDate),
                                endDate: this._formatDateForOData(this.calculateEndDate(sProjectStartDate, task.defaultHours || 8)),
                                status: 'Not Started',
                                sequence: seq,
                                predecessor_ID: null
                            });
                        });
                    }
                });

                await oODataModel.submitBatch(BATCH_GROUP);
                await this._loadBackendData();

                // Step 4: Identify newly created task IDs and store them in localStorage
                const allTaskIds = (oModel.getProperty("/wbsTasks") || [])
                    .filter(t => t.projectId === sProjectId)
                    .map(t => t.id);
                const newTaskIds = allTaskIds.filter(id => !existingTaskIds.includes(id));

                const updatedMap = JSON.parse(localStorage.getItem("projectTemplateTasks") || "{}");
                updatedMap[sProjectId] = newTaskIds;
                localStorage.setItem("projectTemplateTasks", JSON.stringify(updatedMap));

                MessageToast.show("Template tasks imported into WBS");
            } catch (e) {
                MessageToast.show("Project saved but failed to import template tasks");
                console.error("Error auto-importing template to WBS", e);
            }
        },

        handleWbsImport: function (oEvent) {
            const file = oEvent.getParameter("files")[0];
            if (!file) return;

            const oModel = this.getView().getModel();
            const projId = oModel.getProperty("/wbsSelectedProjectId");
            if (!projId) {
                MessageToast.show("Please select a project first.");
                return;
            }

            const proj = (oModel.getProperty("/projects") || []).find(p => p.id === projId);

            const reader = new FileReader();
            reader.onload = async (e) => {
                const text = e.target.result;
                const parsedData = this.parseCSV(text);

                if (parsedData.length === 0) {
                    MessageToast.show("CSV is empty or invalid format.");
                    return;
                }

                const oODataModel = this._getODataModel();
                const existingTasks = (oModel.getProperty("/wbsTasks") || []).filter(t => t.projectId === projId);
                let seq = existingTasks.length;

                try {
                    parsedData.forEach((row) => {
                        const phase = row.phase || 'Imported Phase';
                        const taskName = row.task || row['task name'] || 'Imported Task';
                        const hoursStr = row.hours || row['default hours'] || row['hrs'];
                        const hours = parseInt(hoursStr) || 8;
                        const role = row.role || '';

                        let startDate = row['start date'] || row.startdate || row.start;
                        if (!startDate || isNaN(new Date(startDate + 'T00:00:00').getTime())) {
                            startDate = proj ? proj.startDate : '';
                        }

                        seq++;
                        this._createEntry(oODataModel, "/WBSTasks", {
                            project_ID: projId,
                            phaseName: phase,
                            name: taskName,
                            role: role,
                            resource_ID: null,
                            hours: hours,
                            startDate: this._formatDateForOData(startDate),
                            endDate: this._formatDateForOData(this.calculateEndDate(startDate, hours)),
                            status: 'Not Started',
                            sequence: seq,
                            predecessor_ID: null
                        });
                    });

                    await oODataModel.submitBatch(BATCH_GROUP);
                    MessageToast.show("Successfully imported tasks from CSV.");
                    await this._loadBackendData();
                } catch (err) {
                    MessageToast.show("Failed to import WBS tasks from CSV.");
                    console.error("Error importing WBS from CSV", err);
                }
            };
            reader.readAsText(file);
        },

        onImportCSV: function () {
            // Trigger the hidden FileUploader's file dialog
            var oFileUploader = this.byId("wbsExcelFileUploader");
            if (oFileUploader) {
                // Access the internal file input and click it
                var oDomRef = oFileUploader.getDomRef();
                if (oDomRef) {
                    var oInput = oDomRef.querySelector("input[type='file']");
                    if (oInput) {
                        oInput.click();
                        return;
                    }
                }
                // Fallback: use FeedInput or create a temporary file input
                var oTempInput = document.createElement("input");
                oTempInput.type = "file";
                oTempInput.accept = ".xlsx,.xls,.csv";
                oTempInput.style.display = "none";
                document.body.appendChild(oTempInput);

                var that = this;
                oTempInput.addEventListener("change", function (evt) {
                    var file = evt.target.files[0];
                    if (file) {
                        that._processImportedFile(file);
                    }
                    document.body.removeChild(oTempInput);
                });
                oTempInput.click();
            }
        },

        onImportExcelFile: function (oEvent) {
            var aFiles = oEvent.getParameter("files");
            var file = aFiles && aFiles[0];
            if (!file) return;
            this._processImportedFile(file);
        },

        _loadXLSXLibrary: function () {
            // Dynamically load SheetJS if not already available
            return new Promise(function (resolve, reject) {
                if (window.XLSX) {
                    resolve(window.XLSX);
                    return;
                }
                var script = document.createElement("script");
                script.src = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
                script.onload = function () {
                    if (window.XLSX) {
                        resolve(window.XLSX);
                    } else {
                        reject(new Error("XLSX library failed to initialize"));
                    }
                };
                script.onerror = function () {
                    reject(new Error("Failed to load XLSX library from CDN"));
                };
                document.head.appendChild(script);
            });
        },

        _processImportedFile: function (file) {
            var oModel = this.getView().getModel();
            var projId = oModel.getProperty("/wbsSelectedProjectId");
            if (!projId) {
                MessageToast.show("Please select a project first.");
                return;
            }

            var that = this;

            this._loadXLSXLibrary().then(function (XLSX) {
                var reader = new FileReader();

                reader.onload = function (e) {
                    try {
                        var data = new Uint8Array(e.target.result);
                        var workbook = XLSX.read(data, { type: "array" });
                        var sheetName = workbook.SheetNames[0];
                        var worksheet = workbook.Sheets[sheetName];
                        var jsonData = XLSX.utils.sheet_to_json(worksheet, { raw: false, dateNF: "yyyy-mm-dd", defval: "" });

                        if (!jsonData || jsonData.length === 0) {
                            MessageToast.show("File is empty or has invalid format.");
                            return;
                        }

                        that._importExcelRows(jsonData, projId);
                    } catch (err) {
                        MessageToast.show("Failed to parse file. Please ensure it is a valid Excel/CSV file.");
                        console.error("Error parsing imported file", err);
                    }
                };

                reader.readAsArrayBuffer(file);
            }).catch(function (err) {
                MessageToast.show("Failed to load Excel parsing library.");
                console.error("XLSX library load error", err);
            });
        },

        _findColumnValue: function (row, candidates) {
            // Try to find a column value by checking multiple candidate header names (case-insensitive)
            var keys = Object.keys(row);
            for (var i = 0; i < candidates.length; i++) {
                var candidate = candidates[i].toLowerCase();
                for (var j = 0; j < keys.length; j++) {
                    if (keys[j].toLowerCase().trim() === candidate) {
                        return (row[keys[j]] || "").toString().trim();
                    }
                }
            }
            return "";
        },

        // Same matching logic as _findColumnValue, but returns the matched header string
        // itself (from aHeaders) rather than a row's cell value. Used to compute the
        // default guess shown in the ticket import mapping dialog.
        _findColumnHeader: function (aHeaders, candidates) {
            for (var i = 0; i < candidates.length; i++) {
                var candidate = candidates[i].toLowerCase();
                for (var j = 0; j < aHeaders.length; j++) {
                    if (aHeaders[j].toLowerCase().trim() === candidate) {
                        return aHeaders[j];
                    }
                }
            }
            return "";
        },

        _getMappedValue: function (row, sHeader) {
            if (!sHeader) return "";
            return (row[sHeader] || "").toString().trim();
        },

        _importExcelRows: async function (jsonData, projId) {
            var oModel = this.getView().getModel();
            var projects = oModel.getProperty("/projects") || [];
            var resources = oModel.getProperty("/resources") || [];
            var proj = projects.find(function (p) { return p.id === projId; });

            if (!proj) {
                MessageToast.show("Selected project not found.");
                return;
            }

            var projectStartDate = proj.startDate || "";
            var oODataModel = this._getODataModel();
            var existingTasks = (oModel.getProperty("/wbsTasks") || []).filter(function (t) { return t.projectId === projId; });
            var seq = existingTasks.length;

            // Track per-resource latest end date for chaining
            var resourceEndDateMap = {};

            // First, build up the end dates from existing tasks for each resource
            existingTasks.forEach(function (t) {
                if (t.resourceId && t.endDate) {
                    if (!resourceEndDateMap[t.resourceId] || t.endDate > resourceEndDateMap[t.resourceId]) {
                        resourceEndDateMap[t.resourceId] = t.endDate;
                    }
                }
            });

            // Parse all rows first to calculate dates correctly with resource chaining
            var parsedTasks = [];
            var that = this;

            jsonData.forEach(function (row) {
                var phaseName = that._findColumnValue(row, ["phase / criticality", "phase/criticality", "phase", "criticality"]);
                var taskName = that._findColumnValue(row, ["task name", "task", "name"]);
                var hoursStr = that._findColumnValue(row, ["hrs", "hours", "hour", "default hours"]);
                var predecessorStr = that._findColumnValue(row, ["predecessor", "predecessors", "pred"]);
                var resourceName = that._findColumnValue(row, ["resource", "resource name", "assigned resource", "resources"]);

                if (!taskName) return; // Skip rows without a task name

                var hours = parseInt(hoursStr) || 8;
                var predecessor = predecessorStr ? predecessorStr.toString().trim() : "";

                // Find matching resource by name (case-insensitive)
                var matchedResource = null;
                if (resourceName) {
                    matchedResource = resources.find(function (r) {
                        return r.name.toLowerCase().trim() === resourceName.toLowerCase().trim();
                    });
                }

                var resourceId = matchedResource ? matchedResource.id : null;

                // Calculate start date based on resource chaining
                var startDate = "";
                if (resourceId && resourceEndDateMap[resourceId]) {
                    // Same resource has a previous task — chain from its end date
                    startDate = that.getNextWorkingDay(resourceEndDateMap[resourceId]);
                } else {
                    // First task for this resource or no resource — use project start date
                    startDate = projectStartDate;
                }

                // Calculate end date based on hours
                var endDate = that.calculateEndDate(startDate, hours);

                // Update the resource end date map for chaining
                if (resourceId) {
                    resourceEndDateMap[resourceId] = endDate;
                }

                seq++;
                parsedTasks.push({
                    projectId: projId,
                    phaseName: phaseName || "Imported Phase",
                    name: taskName,
                    hours: hours,
                    predecessor: predecessor,
                    resourceId: resourceId,
                    startDate: startDate,
                    endDate: endDate,
                    sequence: seq
                });
            });

            if (parsedTasks.length === 0) {
                MessageToast.show("No valid tasks found in the file. Please check column headers.");
                return;
            }

            // Create all tasks in OData backend
            try {
                parsedTasks.forEach(function (task) {
                    // Truncate strings to fit backend schema limits
                    var safeName = (task.name || "").substring(0, 100);
                    var safePhase = (task.phaseName || "").substring(0, 100);
                    var safePredecessor = (task.predecessor || "").substring(0, 100);

                    that._createEntry(oODataModel, "/WBSTasks", {
                        project_ID: task.projectId,
                        phaseName: safePhase,
                        name: safeName,
                        role: "",
                        resource_ID: task.resourceId,
                        hours: task.hours,
                        startDate: that._formatDateForOData(task.startDate),
                        endDate: that._formatDateForOData(task.endDate),
                        status: "Not Started",
                        sequence: task.sequence,
                        predecessor_ID: safePredecessor || null
                    });
                });

                await oODataModel.submitBatch(BATCH_GROUP);
                MessageToast.show("Successfully imported " + parsedTasks.length + " tasks from file.");
                await this._loadBackendData();
            } catch (err) {
                MessageToast.show("Failed to import tasks from file.");
                console.error("Error importing tasks from Excel", err);
            }
        },

        // --- Timeline & WBS Logic ---
        onUpdateWbsTaskReallocation: async function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const sTaskId = oContext.getProperty("id");
            const sStatus = oContext.getProperty("status");

            if (sStatus === "Completed") {
                sap.m.MessageBox.error("This task is already marked as 'Completed'. You cannot reallocate a completed task.");
                this._loadBackendData(); // Revert the UI to backend state
                return;
            }

            const newReallocatedToId = oEvent.getParameter("selectedItem") ? oEvent.getParameter("selectedItem").getKey() : null;

            const oODataModel = this._getODataModel();
            const oBoundCtx = oODataModel.bindContext("/WBSTasks(" + sTaskId + ")").getBoundContext();
            oBoundCtx.setProperty("reallocatedTo_ID", newReallocatedToId || null);

            try {
                await oODataModel.submitBatch(BATCH_GROUP);
                sap.m.MessageToast.show("Task reallocation saved");
                await this._loadBackendData();
            } catch (e) {
                sap.m.MessageToast.show("Failed to assign new reallocation");
                console.error(e);
            }
        },

        // ============================================================================
        // SECTION 12. Timeline / Gantt Chart Computation
        // ============================================================================
        onTimelineProjectChange: function () {
            this._computeTimelineData();
        },

        onSetTimelineTasks: function () {
            this.getView().getModel().setProperty("/timelineActiveSection", "tasks");
        },

        onSetTimelineResources: function () {
            this.getView().getModel().setProperty("/timelineActiveSection", "resources");
        },

        _computeTimelineData: function () {
            const oModel = this.getView().getModel();
            const pId = oModel.getProperty("/timelineSelectedProjectId");
            if (!pId) {
                oModel.setProperty("/timelineData", null);
                oModel.setProperty("/timelineResourceData", []);
                return;
            }

            const projects = oModel.getProperty("/projects") || [];
            const proj = projects.find(p => p.id === pId);
            if (!proj) return;

            const allWbsTasks = oModel.getProperty("/wbsTasks") || [];
            const tasks = allWbsTasks
                .filter(t => t.projectId === pId && t.startDate && t.endDate)
                .map(t => {
                    const startTs = this._parseDateToUtcMidnightTimestamp(t.startDate);
                    const endTs = this._parseDateToUtcMidnightTimestamp(t.endDate);
                    return Object.assign({}, t, {
                        _startTs: startTs,
                        _endTs: endTs
                    });
                })
                .filter(t => Number.isFinite(t._startTs) && Number.isFinite(t._endTs) && t._endTs >= t._startTs);

            if (tasks.length === 0) {
                oModel.setProperty("/timelineData", { proj: proj, tasks: [], rows: [], weeks: [] });
                oModel.setProperty("/timelineResourceData", []);
                return;
            }

            const minTime = Math.min(...tasks.map(t => t._startTs));
            const maxTime = Math.max(...tasks.map(t => t._endTs));

            const pStart = this._parseDateToUtcMidnightTimestamp(proj.startDate);
            const pEnd = this._parseDateToUtcMidnightTimestamp(proj.endDate);
            const startTimestamp = Number.isFinite(pStart) ? Math.min(minTime, pStart) : minTime;
            const endTimestamp = Number.isFinite(pEnd) ? Math.max(maxTime, pEnd) : maxTime;

            // Calculate total days inclusive (e.g., Mar 4 to Mar 5 is 2 days)
            const msPerDay = 1000 * 3600 * 24;
            const totalDurationDays = Math.max(1, Math.floor((endTimestamp - startTimestamp) / msPerDay) + 1);

            const resources = oModel.getProperty("/resources") || [];

            // Build the full list of day timestamps for proper bar alignment
            var timelineDayTimestamps = [];
            {
                var d = new Date(startTimestamp);
                d = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
                var dEnd = new Date(endTimestamp);
                dEnd = new Date(Date.UTC(dEnd.getFullYear(), dEnd.getMonth(), dEnd.getDate()));
                while (d <= dEnd) {
                    timelineDayTimestamps.push(d.getTime());
                    d.setUTCDate(d.getUTCDate() + 1);
                }
            }
            var totalCells = timelineDayTimestamps.length;
            var cellWidthPx = 28;

            var enrichedTasks = tasks.map(function (t) {
                var startDayIndex = Math.floor((t._startTs - startTimestamp) / msPerDay);
                var endDayIndex = Math.floor((t._endTs - startTimestamp) / msPerDay);
                var safeStartDay = Math.max(0, Math.min(totalCells - 1, startDayIndex));
                var safeEndDay = Math.max(safeStartDay, Math.min(totalCells - 1, endDayIndex));
                var daySpan = Math.max(1, (safeEndDay - safeStartDay) + 1);

                var leftPct = totalCells > 0 ? (safeStartDay / totalCells) * 100 : 0;
                var widthPct = totalCells > 0 ? (daySpan / totalCells) * 100 : 100;
                if ((leftPct + widthPct) > 100) {
                    widthPct = Math.max(0, 100 - leftPct);
                }
                var leftPx = safeStartDay * cellWidthPx;
                var widthPx = daySpan * cellWidthPx;

                var res = resources.find(function (r) { return r.id === t.resourceId; });
                var taskForUi = Object.assign({}, t);
                delete taskForUi._startTs;
                delete taskForUi._endTs;
                return Object.assign(taskForUi, {
                    leftPct: Math.max(0, Math.min(100, leftPct)),
                    widthPct: Math.max(0, Math.min(100, widthPct)),
                    leftPx: leftPx,
                    widthPx: widthPx,
                    resourceName: res ? res.name : 'Unassigned'
                });
            });

            // Order tasks by their WBS sequence so phases group together predictably
            enrichedTasks.sort(function (a, b) { return (a.sequence || 0) - (b.sequence || 0); });

            // Group tasks into phase-header + task rows for the Task Level Timeline
            var timelineRows = [];
            var phaseGroups = new Map();
            enrichedTasks.forEach(function (t) {
                var sPhase = t.phaseName || 'Unassigned Phase';
                if (!phaseGroups.has(sPhase)) {
                    phaseGroups.set(sPhase, { phaseName: sPhase, tasks: [], totalHours: 0, minLeftPx: Infinity, maxRightPx: -Infinity });
                }
                var g = phaseGroups.get(sPhase);
                g.tasks.push(t);
                g.totalHours += (t.hours || 0);
                g.minLeftPx = Math.min(g.minLeftPx, t.leftPx);
                g.maxRightPx = Math.max(g.maxRightPx, t.leftPx + t.widthPx);
            });
            phaseGroups.forEach(function (g) {
                timelineRows.push({
                    rowType: 'phase',
                    phaseName: g.phaseName,
                    taskCount: g.tasks.length,
                    totalHours: g.totalHours,
                    leftPx: g.minLeftPx,
                    widthPx: Math.max(cellWidthPx, g.maxRightPx - g.minLeftPx)
                });
                g.tasks.forEach(function (t) {
                    timelineRows.push(Object.assign({ rowType: 'task' }, t));
                });
            });

            const weeks = [];
            const dayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
            // Use UTC to avoid DST shifts creating duplicate/missing days
            let currentDay = new Date(startTimestamp);
            currentDay = new Date(Date.UTC(currentDay.getFullYear(), currentDay.getMonth(), currentDay.getDate()));

            let endDay = new Date(endTimestamp);
            endDay = new Date(Date.UTC(endDay.getFullYear(), endDay.getMonth(), endDay.getDate()));

            let weekIndex = 1;

            if (totalDurationDays > 0) {
                while (currentDay <= endDay) {
                    const days = [];

                    while (currentDay <= endDay) {
                        const dateObj = new Date(currentDay);
                        const dayOfWeek = dateObj.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
                        const dateNum = dateObj.getUTCDate();
                        const monthNum = dateObj.getUTCMonth() + 1;

                        days.push({
                            label: `${String(dateNum).padStart(2, '0')}/${String(monthNum).padStart(2, '0')}`,
                            fullDate: `${dateObj.getUTCMonth() + 1}/${dateNum}/${dateObj.getUTCFullYear()}`,
                            isWeekend: dayOfWeek === 0 || dayOfWeek === 6
                        });

                        // Increment by exactly 24 hours in UTC
                        currentDay.setUTCDate(currentDay.getUTCDate() + 1);

                        // Week ends on Sunday (dayOfWeek === 0) — Mon-to-Sun weeks
                        if (dayOfWeek === 0) {
                            break;
                        }
                    }

                    if (days.length > 0) {
                        weeks.push({
                            label: `Week ${weekIndex}`,
                            days: days,
                            daysCount: days.length
                        });
                        weekIndex++;
                    }
                }
            } else {
                weeks.push({ label: "Week 1", days: [], daysCount: 1 });
            }
            var gridMinWidth = totalCells * 28;
            oModel.setProperty("/timelineData", { proj: proj, tasks: enrichedTasks, rows: timelineRows, weeks: weeks, totalDayCells: totalCells, gridMinWidth: gridMinWidth + 'px' });

            // Compute Resource timeline data
            const map = new Map();
            enrichedTasks.forEach(task => {
                const rId = task.resourceId || 'unassigned';
                if (!map.has(rId)) {
                    map.set(rId, {
                        resourceId: rId,
                        resourceName: task.resourceName,
                        totalHours: 0,
                        tasks: []
                    });
                }
                const group = map.get(rId);
                group.totalHours += task.hours;

                // Position sequentially
                const topPx = (group.tasks.length * 32) + 8;
                group.tasks.push({ ...task, topPx: topPx });
            });

            const rData = Array.from(map.values()).map(r => {
                r.heightPx = (r.tasks.length * 32) + 16;
                return r;
            });

            oModel.setProperty("/timelineResourceData", rData);

            // Set min-width on grid areas after SAPUI5 renders
            setTimeout(function () {
                var gridAreas = document.querySelectorAll('.timelineGridArea');
                gridAreas.forEach(function (area) {
                    area.style.minWidth = gridMinWidth + 'px';
                });
            }, 200);
        },

        // ============================================================================
        // SECTION 13. Value Formatters (Currency & Date)
        // ============================================================================
        formatCurrency: function (value) {
            if (value === null || value === undefined) return "";
            // Changed formatting to include .00 exactly like your images
            return parseFloat(value).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
        },

        formatDate: function (dateStr) {
            if (!dateStr) return "";
            const sNormalized = (typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr))
                ? dateStr + "T00:00:00"
                : dateStr;
            const oDate = new Date(sNormalized);
            if (isNaN(oDate.getTime())) return "";
            return DateFormat.getDateInstance({ style: "medium" }).format(oDate);
        },
        // ============================================================================
        // SECTION 14. My Timesheet — Employee Tasks, Timers & Work Logs
        // ============================================================================
        onEmployeeResourceChange: function () {
            this.getView().getModel().setProperty("/onBehalfOfId", ""); // Reset on behalf when primary changes
            this._computeEmployeeTasks();
        },

        _computeEmployeeTasks: function () {
            const oModel = this.getView().getModel();
            const resourceId = oModel.getProperty("/employeeSelectedResourceId");
            if (!resourceId) {
                oModel.setProperty("/employeeTasks", []);
                oModel.setProperty("/employeeTimeSummary", null);
                this._stopEmployeeTimer();
                return;
            }

            const allTasks = oModel.getProperty("/wbsTasks") || [];
            const projects = oModel.getProperty("/projects") || [];
            const workLogs = oModel.getProperty("/workLogs") || [];
            const resources = oModel.getProperty("/resources") || [];
            const timeData = this._getTimeTrackingData();

            const employeeTasks = allTasks
                .filter(t => t.resourceId === resourceId || t.reallocatedToId === resourceId)
                .map(t => {
                    const proj = projects.find(p => p.id === t.projectId);

                    let reallocationStatusText = "";
                    let isReallocatedToSomeoneElse = false;

                    if (t.resourceId === resourceId && t.reallocatedToId && t.reallocatedToId !== resourceId) {
                        const targetRes = resources.find(r => r.id === t.reallocatedToId);
                        reallocationStatusText = "Reallocated To: " + (targetRes ? targetRes.name : "Unknown");
                        isReallocatedToSomeoneElse = true;
                    } else if (t.reallocatedToId === resourceId && t.resourceId !== resourceId) {
                        const sourceRes = resources.find(r => r.id === t.resourceId);
                        reallocationStatusText = "Reallocated From: " + (sourceRes ? sourceRes.name : "Unknown");
                    }

                    // Sum previously formally logged hours from database
                    const dbHours = workLogs
                        .filter(wl => wl.wbs_ID === t.id && wl.employee_ID === resourceId)
                        .reduce((s, wl) => s + (wl.hours || 0), 0);

                    // Add current unlogged timer time
                    const td = timeData[t.id] || {};
                    const unloggedHours = td.workedHours || 0;
                    const startedAt = td.startedAt || null;

                    let liveHours = dbHours + unloggedHours;
                    if (startedAt && t.status === "Working") {
                        liveHours += (Date.now() - startedAt) / 3600000;
                    }

                    return {
                        ...t,
                        projectName: proj ? proj.name : "Unknown",
                        reallocationStatusText: reallocationStatusText,
                        isReallocatedToSomeoneElse: isReallocatedToSomeoneElse,
                        workedHours: liveHours,
                        liveWorkedHours: Math.round(liveHours * 100) / 100,
                        elapsedDisplay: this._formatElapsed(liveHours),
                        startedAt: startedAt,
                        progressPercent: t.hours > 0 ? Math.min(100, Math.round((liveHours / t.hours) * 100)) : 0,
                        isOvertime: liveHours > t.hours
                    };
                });

            oModel.setProperty("/employeeTasks", employeeTasks);

            // Filter and enrich tickets assigned to this employee (same pattern as tasks)
            const allTickets = oModel.getProperty("/tickets") || [];
            const ticketTimeData = this._getTimeTrackingData();
            const employeeTickets = allTickets
                .filter(t => this._getTicketAssignmentStatusForResource(t, resourceId).isAssigned)
                .map(t => {
                    const oAssignStatus = this._getTicketAssignmentStatusForResource(t, resourceId);
                    const assignmentText = oAssignStatus.reallocationText;
                    const isLoggingDisabled = !oAssignStatus.canLog;

                    // This employee's OWN progress on the ticket, not the ticket's shared/aggregate
                    // status — so one assignee finishing their share doesn't show as Completed for
                    // every other assignee on the same ticket.
                    const myProgress = this._getEmployeeTicketProgress(t, resourceId);

                    // This employee's own share of the ticket's planned hours (from TicketAssignments),
                    // not the ticket's total — falls back to the ticket total for legacy tickets that
                    // predate multi-assignee shares (no TicketAssignments rows at all). Uses the same
                    // row-lookup as progress so that work reassigned TO this employee shows that
                    // person's share, instead of wrongly falling back to the ticket's full hours.
                    const oMyAssignment = this._findMyTicketAssignmentRow(t, resourceId);
                    const iMyPlannedHours = oMyAssignment ? oMyAssignment.hours : (t.hours || 0);

                    // Sum previously logged hours from WorkLogs (ticket-based)
                    const dbHours = workLogs
                        .filter(wl => wl.ticket_ID === t.id && wl.employee_ID === resourceId)
                        .reduce((s, wl) => s + (wl.hours || 0), 0);

                    // Add current unlogged timer time
                    const tKey = "ticket_" + t.id;
                    const td = ticketTimeData[tKey] || {};
                    const unloggedHours = td.workedHours || 0;
                    const startedAt = td.startedAt || null;

                    let liveHours = dbHours + unloggedHours;
                    if (startedAt && myProgress === "Working") {
                        liveHours += (Date.now() - startedAt) / 3600000;
                    }

                    return {
                        ...t,
                        hours: iMyPlannedHours,
                        status: myProgress,
                        assignmentText: assignmentText,
                        isLoggingDisabled: isLoggingDisabled,
                        workedHours: liveHours,
                        liveWorkedHours: Math.round(liveHours * 100) / 100,
                        elapsedDisplay: this._formatElapsed(liveHours),
                        startedAt: startedAt,
                        progressPercent: iMyPlannedHours > 0 ? Math.min(100, Math.round((liveHours / iMyPlannedHours) * 100)) : 0,
                        isOvertime: iMyPlannedHours > 0 && liveHours > iMyPlannedHours
                    };
                });
            oModel.setProperty("/employeeTickets", employeeTickets);

            // Compute summary (ticket-based)
            const totalPlannedHours = employeeTickets.reduce((s, t) => s + (t.hours || 0), 0);
            const totalWorkedHours = employeeTickets.reduce((s, t) => s + (t.liveWorkedHours || 0), 0);
            const completedCount = employeeTickets.filter(t => t.status === "Completed").length;
            const inProgressCount = employeeTickets.filter(t => t.status === "Working").length;
            const totalCount = employeeTickets.length;

            const nonBillableLogs = workLogs.filter(wl => wl.employee_ID === resourceId && wl.isBillable === false);
            const totalNonBillableHours = nonBillableLogs.reduce((s, wl) => s + (wl.hours || 0), 0);
            oModel.setProperty("/employeeNonBillableLogs", nonBillableLogs);

            oModel.setProperty("/employeeTimeSummary", {
                totalPlannedHours: totalPlannedHours,
                totalWorkedDisplay: this._formatElapsed(totalWorkedHours),
                completedCount: completedCount,
                inProgressCount: inProgressCount,
                totalCount: totalCount,
                completionPercent: totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0,
                totalNonBillableHours: totalNonBillableHours
            });

            // Start/stop timer if any task OR ticket is Working
            const anyWorking = employeeTasks.some(t => t.status === "Working") || employeeTickets.some(t => t.status === "Working");
            if (anyWorking) {
                this._startEmployeeTimer();
            } else {
                this._stopEmployeeTimer();
            }
        },

        _formatElapsed: function (hours) {
            if (!hours || hours <= 0) return "0h 0m";
            const h = Math.floor(hours);
            const m = Math.round((hours - h) * 60);
            return h + "h " + m + "m";
        },

        _getTimeTrackingData: function () {
            try { return JSON.parse(localStorage.getItem("employeeTimeTracking") || "{}"); } catch (e) { return {}; }
        },

        _saveTimeTrackingData: function (data) {
            localStorage.setItem("employeeTimeTracking", JSON.stringify(data));
        },

        _startEmployeeTimer: function () {
            if (this._employeeTimerInterval) return;
            const that = this;
            this._employeeTimerInterval = setInterval(function () {
                that._computeEmployeeTasks();
            }, 60000);
        },

        _stopEmployeeTimer: function () {
            if (this._employeeTimerInterval) {
                clearInterval(this._employeeTimerInterval);
                this._employeeTimerInterval = null;
            }
        },

        _updateEmployeeTaskStatus: async function (task, sNewStatus) {
            const now = Date.now();
            const timeData = this._getTimeTrackingData();
            if (!timeData[task.id]) {
                timeData[task.id] = { workedHours: 0, startedAt: null };
            }

            if (sNewStatus === "Working") {
                timeData[task.id].startedAt = now;
            } else if (sNewStatus === "Paused" || sNewStatus === "Completed") {
                if (timeData[task.id].startedAt) {
                    const elapsed = (now - timeData[task.id].startedAt) / 3600000;
                    timeData[task.id].workedHours = (timeData[task.id].workedHours || 0) + elapsed;
                    timeData[task.id].startedAt = null;
                }
            }
            this._saveTimeTrackingData(timeData);

            // Update models
            const oModel = this.getView().getModel();
            const employeeTasks = oModel.getProperty("/employeeTasks") || [];
            const empIdx = employeeTasks.findIndex(t => t.id === task.id);
            if (empIdx > -1) {
                employeeTasks[empIdx].status = sNewStatus;
                oModel.setProperty("/employeeTasks", [...employeeTasks]);
            }

            const allTasks = oModel.getProperty("/wbsTasks") || [];
            const mainIdx = allTasks.findIndex(t => t.id === task.id);
            if (mainIdx > -1) {
                allTasks[mainIdx].status = sNewStatus;
                oModel.setProperty("/wbsTasks", allTasks);
            }

            const oODataModel = this._getODataModel();
            try {
                const oCtx = await this._findEntityContextById(oODataModel, "WBSTasks", task.id);
                if (oCtx) {
                    await oCtx.setProperty("status", sNewStatus);
                    await oODataModel.submitBatch(BATCH_GROUP);
                }
            } catch (e) {
                console.error("Error updating task status", e);
                MessageToast.show("Failed to save task status");
            }
            this._computeEmployeeTasks();
            this._computeTimesheetData();
        },



        onEmployeeTaskEditDialog: function (oEvent) {
            const task = oEvent.getSource().getBindingContext().getObject();
            const oModel = this.getView().getModel();

            // Find existing work log for this task
            const workLogs = oModel.getProperty("/workLogs") || [];
            const employeeId = oModel.getProperty("/employeeSelectedResourceId");
            const existingLogs = workLogs.filter(wl => wl.wbs_ID === task.id && wl.employee_ID === employeeId);
            existingLogs.sort((a, b) => new Date(b.date) - new Date(a.date));
            const latestLog = existingLogs[0];

            task.logHours = latestLog ? latestLog.hours : "";
            task.logDescription = latestLog ? latestLog.description : "";
            task.existingLogId = latestLog ? (latestLog.ID || latestLog.id) : null;

            this.getView().getModel().setProperty("/editingEmployeeTask", Object.assign({}, task));
            this._openDialog("EditEmployeeTask");
        },

        onCloseEmployeeTaskEdit: function (oEvent) {
            oEvent.getSource().getParent().close();
        },

        onSaveEmployeeTaskEdit: async function (oEvent) {
            const oModel = this.getView().getModel();
            const editedTask = oModel.getProperty("/editingEmployeeTask");

            if (!editedTask.logHours || !editedTask.logDescription) {
                sap.m.MessageToast.show("Please enter hours and description");
                return;
            }

            const oODataModel = this._getODataModel();
            try {
                if (editedTask.existingLogId) {
                    const oBoundCtx = oODataModel.bindContext("/WorkLogs(" + editedTask.existingLogId + ")").getBoundContext();
                    oBoundCtx.setProperty("hours", parseFloat(editedTask.logHours) || 0);
                    oBoundCtx.setProperty("description", editedTask.logDescription);
                } else {
                    const oPayload = {
                        employee_ID: oModel.getProperty("/employeeSelectedResourceId"),
                        date: this._formatDateForOData(new Date()),
                        hours: parseFloat(editedTask.logHours) || 0,
                        isBillable: true,
                        nonBillableType: null,
                        description: editedTask.logDescription
                    };
                    if (editedTask.isTicket) {
                        oPayload.ticket_ID = editedTask.id;
                    } else {
                        oPayload.wbs_ID = editedTask.id;
                    }
                    this._createEntry(oODataModel, "/WorkLogs", oPayload);
                }
                await oODataModel.submitBatch(BATCH_GROUP);
                sap.m.MessageToast.show("Work log saved successfully");
                oEvent.getSource().getParent().close();
                await this._loadBackendData();
            } catch (e) {
                console.error("Error saving work log from task edit", e);
                sap.m.MessageToast.show("Failed to save work log");
            }
        },

        onEmployeeTaskStart: function (oEvent) {
            const task = oEvent.getSource().getBindingContext().getObject();
            this._updateEmployeeTaskStatus(task, "Working");
        },

        onEmployeeTaskPause: function (oEvent) {
            const task = oEvent.getSource().getBindingContext().getObject();
            this._updateEmployeeTaskStatus(task, "Paused");
        },

        onEmployeeTaskStop: function (oEvent) {
            const task = oEvent.getSource().getBindingContext().getObject();
            sap.m.MessageBox.confirm("Do you want to log your work?", {
                title: "Log Work",
                actions: [sap.m.MessageBox.Action.YES, sap.m.MessageBox.Action.NO],
                emphasizedAction: sap.m.MessageBox.Action.YES,
                onClose: (sAction) => {
                    if (sAction === sap.m.MessageBox.Action.YES) {
                        this._updateEmployeeTaskStatus(task, "Paused");
                        this._startLogWorkFlow(task);
                    } else {
                        // Just stop timer and keep it Paused instead of completing
                        this._updateEmployeeTaskStatus(task, "Paused");
                    }
                }
            });
        },

        _startLogWorkFlow: function (task) {
            const oModel = this.getView().getModel();

            // Check if there are any unlogged hours in local storage
            const timeData = this._getTimeTrackingData();
            const unloggedHours = (timeData[task.id] && timeData[task.id].workedHours) ? timeData[task.id].workedHours : 0;

            // Format to 2 decimal places if there's unlogged time
            const initialHours = unloggedHours > 0 ? (Math.round(unloggedHours * 100) / 100).toString() : "";

            const today = new Date();
            const todayStr = today.getFullYear() + "-" +
                String(today.getMonth() + 1).padStart(2, '0') + "-" +
                String(today.getDate()).padStart(2, '0');

            const activeEmployeeId = oModel.getProperty("/employeeSelectedResourceId");
            const resources = oModel.getProperty("/resources") || [];
            const activeEmp = resources.find(r => r.id === activeEmployeeId);

            oModel.setProperty("/newWorkLog", {
                taskId: task.id, // Keep track of the task ID 
                taskName: task.name,
                projectName: task.projectName,
                projectId: task.projectId,
                employeeId: activeEmployeeId,
                employeeName: activeEmp ? activeEmp.name : activeEmployeeId,
                date: todayStr,
                hours: initialHours,
                isBillable: true,
                nonBillableType: "",
                description: ""
            });

            this._openDialog("LogWork");
        },

        onSaveWorkLog: async function () {
            const oModel = this.getView().getModel();
            const wl = oModel.getProperty("/newWorkLog");

            if (!wl.date || !wl.hours || !wl.description || (!wl.isBillable && !wl.nonBillableType)) {
                MessageToast.show("Please fill all required fields");
                return;
            }

            const isTicket = !!wl.ticketId && !wl.taskId;

            const oODataModel = this._getODataModel();
            try {
                const oPayload = {
                    employee_ID: wl.employeeId,
                    date: this._formatDateForOData(wl.date),
                    hours: parseFloat(wl.hours) || 0,
                    isBillable: wl.isBillable,
                    nonBillableType: wl.isBillable ? null : wl.nonBillableType,
                    description: wl.description
                };

                if (isTicket) {
                    oPayload.ticket_ID = wl.ticketId;
                } else {
                    oPayload.project_ID = wl.projectId;
                    oPayload.wbs_ID = wl.taskId;
                }

                this._createEntry(oODataModel, "/WorkLogs", oPayload);
                await oODataModel.submitBatch(BATCH_GROUP);

                // Clear out local timer if it was logged
                const timeData = this._getTimeTrackingData();
                if (isTicket) {
                    const tKey = "ticket_" + wl.ticketId;
                    if (timeData[tKey]) {
                        timeData[tKey].workedHours = 0;
                        this._saveTimeTrackingData(timeData);
                    }
                    this.byId("LogWorkDialog").close();
                    await this._updateTicketStatus({ id: wl.ticketId }, "Completed");
                } else {
                    if (timeData[wl.taskId]) {
                        timeData[wl.taskId].workedHours = 0;
                        this._saveTimeTrackingData(timeData);
                    }
                    this.byId("LogWorkDialog").close();
                    await this._updateEmployeeTaskStatus({ id: wl.taskId }, "Completed");
                }

                sap.m.MessageToast.show("Work entry logged successfully");
                await this._loadBackendData();
            } catch (e) {
                MessageToast.show("Failed to save work log");
                console.error("Error saving work log", e);
            }
        },

        onCloseWorkLogDialog: function () {
            this.byId("LogWorkDialog").close();
        },

        // ============================================================
        // Manual Log Work Logic
        // ============================================================

        onOpenManualLogWork: function () {
            const oModel = this.getView().getModel();
            const resourceId = oModel.getProperty("/employeeSelectedResourceId");

            if (!resourceId) {
                sap.m.MessageToast.show("Please select an employee first");
                return;
            }

            const today = new Date();
            const todayStr = today.getFullYear() + "-" +
                String(today.getMonth() + 1).padStart(2, '0') + "-" +
                String(today.getDate()).padStart(2, '0');

            oModel.setProperty("/newManualWorkLog", {
                employeeId: resourceId,
                projectId: "",
                ticketId: "",
                date: todayStr,
                hours: "",
                isBillable: true,
                nonBillableType: "",
                description: "",
                modules: "",
                ticketNo: "",
                ticketDescription: ""
            });

            // Make sure the dropdown for tasks is initially empty
            oModel.setProperty("/manualTasks", []);
            oModel.setProperty("/manualTickets", []);

            // Filter the projects dropdown so it only contains projects this employee has assignments for
            const allTasks = oModel.getProperty("/wbsTasks") || [];
            const allTickets = oModel.getProperty("/tickets") || [];
            const allProjects = oModel.getProperty("/projects") || [];

            const userProjectIds = new Set(allTasks.filter(t => {
                if (t.resourceId === resourceId && t.reallocatedToId && t.reallocatedToId !== resourceId) return false;
                return t.resourceId === resourceId || t.reallocatedToId === resourceId;
            }).map(t => t.projectId));

            allTickets.filter(t =>
                this._canEmployeeLogOnTicket(t, resourceId)
            ).forEach(t => {
                if (t.projectId) userProjectIds.add(t.projectId);
            });

            const manualProjects = allProjects.filter(p => userProjectIds.has(p.id));
            oModel.setProperty("/manualProjects", manualProjects);

            this._openDialog("ManualLogWork");
        },

        onManualProjectChange: function (oEvent) {
            const oModel = this.getView().getModel();
            const sProjectId = oEvent.getSource().getSelectedKey();
            const resourceId = oModel.getProperty("/newManualWorkLog/employeeId");

            const allTasks = oModel.getProperty("/wbsTasks") || [];
            // Filter tasks assigned to this employee on this project
            const filteredTasks = allTasks.filter(t => {
                if (t.projectId !== sProjectId) return false;

                // If it belongs to me originally, but I assigned it away, it's locked out.
                if (t.resourceId === resourceId && t.reallocatedToId && t.reallocatedToId !== resourceId) return false;

                // Include if I am the original owner (and it's not reallocated away), OR if it's reallocated directly to me.
                return t.resourceId === resourceId || t.reallocatedToId === resourceId;
            });

            oModel.setProperty("/manualTasks", filteredTasks);
            oModel.setProperty("/newManualWorkLog/ticketId", "");

            // Also filter tickets by project and resource to find distinct modules
            const allTickets = oModel.getProperty("/tickets") || [];
            const empTickets = allTickets.filter(t =>
                t.projectId === sProjectId &&
                this._canEmployeeLogOnTicket(t, resourceId)
            );

            // Extract unique modules
            const uniqueModules = [...new Set(empTickets.map(t => t.module).filter(Boolean))].map(m => ({ module: m }));
            oModel.setProperty("/manualModules", uniqueModules);
            oModel.setProperty("/newManualWorkLog/module", "");

            // Initially set tickets to empty until a module is chosen
            oModel.setProperty("/manualTickets", []);
            oModel.setProperty("/newManualWorkLog/ticketId", "");
            oModel.setProperty("/newManualWorkLog/ticketDescription", "");
            oModel.setProperty("/newManualWorkLog/ticketNo", "");
        },

        onManualModuleChange: function (oEvent) {
            const oModel = this.getView().getModel();
            const sModule = oEvent.getSource().getSelectedKey();
            const sProjectId = oModel.getProperty("/newManualWorkLog/projectId");
            const resourceId = oModel.getProperty("/newManualWorkLog/employeeId");

            const allTickets = oModel.getProperty("/tickets") || [];
            const filteredTickets = allTickets.filter(t =>
                t.projectId === sProjectId &&
                t.module === sModule &&
                this._canEmployeeLogOnTicket(t, resourceId)
            );

            oModel.setProperty("/manualTickets", filteredTickets);
            oModel.setProperty("/newManualWorkLog/ticketId", "");
            oModel.setProperty("/newManualWorkLog/ticketDescription", "");
            oModel.setProperty("/newManualWorkLog/ticketNo", "");
        },

        onTicketChange: function (oEvent) {
            const oModel = this.getView().getModel();
            const sSelectedKey = oEvent.getSource().getSelectedKey();
            const aTickets = oModel.getProperty("/tickets") || [];
            const oTicket = aTickets.find(t => String(t.id) === String(sSelectedKey) || String(t.ID) === String(sSelectedKey) || String(t.ticketNo) === String(sSelectedKey));
            const sDesc = oTicket ? (oTicket.description || oTicket.desc || "") : "";
            oModel.setProperty("/newManualWorkLog/ticketId", oTicket ? oTicket.id : "");
            oModel.setProperty("/newManualWorkLog/ticketNo", oTicket ? oTicket.ticketNo : "");
            oModel.setProperty("/newManualWorkLog/ticketDescription", sDesc);
        },

        onSaveManualWorkLog: async function () {
            const oModel = this.getView().getModel();
            const wl = oModel.getProperty("/newManualWorkLog");

            if (!wl.date || !wl.hours || !wl.description) {
                sap.m.MessageToast.show("Please fill all required fields");
                return;
            }
            if (wl.isBillable && (!wl.projectId || !wl.ticketId)) {
                sap.m.MessageToast.show("Please select Project and Ticket for billable work");
                return;
            }
            if (!wl.isBillable && !wl.nonBillableType) {
                sap.m.MessageToast.show("Please select a Non-Billable Category");
                return;
            }
            if (parseFloat(wl.hours) <= 0) {
                sap.m.MessageToast.show("Logged hours must be greater than zero.");
                return;
            }
            if (wl.isBillable && wl.ticketId) {
                const oTicketToLog = (oModel.getProperty("/tickets") || []).find(t => String(t.id) === String(wl.ticketId));
                if (oTicketToLog && !this._canEmployeeLogOnTicket(oTicketToLog, wl.employeeId)) {
                    sap.m.MessageToast.show("You've already completed this ticket — it can't be logged again.");
                    return;
                }
            }

            const oODataModel = this._getODataModel();
            try {
                this._createEntry(oODataModel, "/WorkLogs", {
                    wbs_ID: null,
                    ticket_ID: wl.isBillable ? wl.ticketId : null,
                    employee_ID: wl.employeeId,
                    date: this._formatDateForOData(wl.date),
                    hours: parseFloat(wl.hours) || 0,
                    isBillable: wl.isBillable,
                    nonBillableType: wl.isBillable ? null : wl.nonBillableType,
                    description: wl.description
                });

                await oODataModel.submitBatch(BATCH_GROUP);

                if (wl.isBillable && wl.ticketId) {
                    const allTickets = oModel.getProperty("/tickets") || [];
                    const matchedTicket = allTickets.find(t => String(t.id) === String(wl.ticketId));
                    // Compare against THIS employee's own progress, not the ticket's shared status:
                    // when a co-assignee had already driven the ticket to Completed, this guard
                    // skipped the update entirely and the logger's own progress stayed behind.
                    if (matchedTicket && this._getEmployeeTicketProgress(matchedTicket, wl.employeeId) !== "Completed") {
                        await this._updateTicketStatus(matchedTicket, "Completed", wl.employeeId);
                    }

                    // Clear out local timer if it was running/paused
                    const timeData = this._getTimeTrackingData();
                    const tKey = "ticket_" + wl.ticketId;
                    if (timeData[tKey]) {
                        timeData[tKey].workedHours = 0;
                        timeData[tKey].startedAt = null;
                        this._saveTimeTrackingData(timeData);
                    }
                }

                this.byId("ManualLogWorkDialog").close();
                sap.m.MessageToast.show("Manual work entry logged successfully");
                await this._loadBackendData();
            } catch (e) {
                sap.m.MessageToast.show("Failed to save work log");
                console.error("Error saving manual work log", e);
            }
        },

        onCloseManualWorkLogDialog: function () {
            this.byId("ManualLogWorkDialog").close();
        },

        // ============================================================================
        // SECTION 15. E-Diary — Consolidated Reporting, Filters & Deletion
        // ============================================================================
        _computeTimesheetData: function () {
            const oModel = this.getView().getModel();
            const workLogs = oModel.getProperty("/workLogs") || [];
            const wbsTasks = oModel.getProperty("/wbsTasks") || [];
            const projects = oModel.getProperty("/projects") || [];
            const resources = oModel.getProperty("/resources") || [];
            const tickets = oModel.getProperty("/tickets") || [];
            const ticketAssignments = oModel.getProperty("/ticketAssignments") || [];
            const filters = oModel.getProperty("/timesheetFilters") || {};

            // Per-ticket average hours per assigned employee: total logged hours on the ticket ÷
            // number of employees assigned to it (primary "Assign" resource + active TicketAssignments
            // rows). "Re-Assign" (onBehalfOf) is excluded — it's a delegation flag, not an extra worker.
            const mLoggedHoursByTicket = {};
            workLogs.forEach(log => {
                if (!log.ticket_ID) return;
                mLoggedHoursByTicket[log.ticket_ID] = (mLoggedHoursByTicket[log.ticket_ID] || 0) + (parseFloat(log.hours) || 0);
            });
            const mAvgHoursByTicket = {};
            tickets.forEach(ticket => {
                // Count DISTINCT assigned people. The ticket's primary resourceId is also written as
                // one of the TicketAssignments rows (onSaveEditTicket sets it to the first assignee),
                // so adding the two counts together double-counted that person and made the average
                // too low — a 2-person ticket divided its hours by 3.
                const aActiveForTicket = ticketAssignments.filter(a => a.ticketId === ticket.id && a.status !== 'Removed');
                const oAssigneeIds = new Set(aActiveForTicket.map(a => a.resourceId).filter(Boolean));
                if (oAssigneeIds.size === 0 && ticket.resourceId) oAssigneeIds.add(ticket.resourceId);
                const assigneeCount = oAssigneeIds.size;
                const totalLogged = mLoggedHoursByTicket[ticket.id] || 0;
                mAvgHoursByTicket[ticket.id] = assigneeCount > 0 ? Math.round((totalLogged / assigneeCount) * 100) / 100 : null;
            });

            let enriched = workLogs.map(log => {
                const res = resources.find(r => r.id === log.employee_ID) || {};
                let enrichedLog = {
                    id: log.id,
                    date: log.date,
                    hours: log.hours,
                    isBillable: log.isBillable,
                    nonBillableType: log.nonBillableType,
                    description: log.description,
                    employeeId: log.employee_ID,
                    employeeName: res.name || log.employee_ID || "Unknown",
                    wbsId: log.wbs_ID || "",
                    ticketId: log.ticket_ID || "",
                    reallocationStatusText: "",
                    projectId: "",
                    projectName: "",
                    ticketNo: "",
                    ticketDescription: "",
                    taskName: "",
                    phaseName: "",
                    status: "None",
                    avgHoursPerEmployee: null
                };

                if (log.ticket_ID) {
                    const ticket = tickets.find(t => String(t.id) === String(log.ticket_ID)) || {};
                    enrichedLog.ticketId = ticket.id || log.ticket_ID;
                    enrichedLog.ticketNo = ticket.ticketNo || "Ticket";
                    enrichedLog.ticketDescription = ticket.description || "";
                    enrichedLog.projectId = ticket.projectId || "";
                    enrichedLog.projectName = ticket.projectName || "NA";
                    // Trust the ticket's own status field here rather than re-deriving it from
                    // TicketAssignments.progress: _updateTicketStatus already keeps it correctly in
                    // sync as the aggregate whenever an assignee acts, and this also respects a
                    // status set directly via the Edit Ticket dialog. Re-deriving here instead was a
                    // bug — a ticket already marked Completed showed as Not Started because its
                    // assignment rows had never individually recorded progress.
                    enrichedLog.status = ticket.status || "Not Started";
                    enrichedLog.avgHoursPerEmployee = mAvgHoursByTicket[enrichedLog.ticketId];
                    if (enrichedLog.avgHoursPerEmployee === undefined) enrichedLog.avgHoursPerEmployee = null;

                    enrichedLog.reallocationStatusText = this._getTicketAssignmentStatusForResource(ticket, log.employee_ID).reallocationText;
                } else if (log.wbs_ID) {
                    const task = wbsTasks.find(t => String(t.id) === String(log.wbs_ID)) || {};
                    const proj = projects.find(p => String(p.id) === String(task.projectId)) || {};
                    enrichedLog.wbsId = task.id || log.wbs_ID;
                    enrichedLog.taskName = task.name || "Task";
                    enrichedLog.phaseName = task.phaseName || "";
                    enrichedLog.projectId = task.projectId || "";
                    enrichedLog.projectName = proj.name || task.projectId || "NA";
                    enrichedLog.status = task.status || "Not Started";

                    if (task.resourceId === log.employee_ID && task.reallocatedToId && task.reallocatedToId !== log.employee_ID) {
                        const targetRes = resources.find(r => r.id === task.reallocatedToId);
                        enrichedLog.reallocationStatusText = "Reallocated To: " + (targetRes ? targetRes.name : "Unknown");
                    } else if (task.reallocatedToId === log.employee_ID && task.resourceId !== log.employee_ID) {
                        const sourceRes = resources.find(r => r.id === task.resourceId);
                        enrichedLog.reallocationStatusText = "Reallocated From: " + (sourceRes ? sourceRes.name : "Unknown");
                    }
                }
                return enrichedLog;
            });

            // Consolidate ticket-based rows into one row per ticket (not one per assignee/WorkLog):
            // combine every contributor's name and sum their logged hours. WBS-task rows are left
            // per-WorkLog as before — this only applies to tickets.
            const aTicketRows = enriched.filter(r => r.ticketId);
            const aNonTicketRows = enriched.filter(r => !r.ticketId);
            const mByTicket = {};
            aTicketRows.forEach(r => {
                if (!mByTicket[r.ticketId]) {
                    mByTicket[r.ticketId] = Object.assign({}, r, { id: "ticket_" + r.ticketId, hours: 0, employeeIds: [], employeeNames: [] });
                }
                const agg = mByTicket[r.ticketId];
                agg.hours += (parseFloat(r.hours) || 0);
                if (r.employeeId && agg.employeeIds.indexOf(r.employeeId) === -1) {
                    agg.employeeIds.push(r.employeeId);
                    agg.employeeNames.push(r.employeeName);
                }
                if (r.date && (!agg.date || r.date > agg.date)) agg.date = r.date;
                agg.isBillable = agg.isBillable && r.isBillable;
            });
            const aConsolidatedTicketRows = Object.keys(mByTicket).map(k => {
                const agg = mByTicket[k];
                agg.employeeId = agg.employeeIds[0] || "";
                agg.employeeName = agg.employeeNames.join(", ");
                return agg;
            });
            enriched = aNonTicketRows.concat(aConsolidatedTicketRows);

            // Add dummy rows for assigned tasks
            const tasksWithLogs = new Set(enriched.filter(log => log.wbsId).map(log => log.wbsId));
            const assignedTasks = wbsTasks.filter(t => t.resourceId);

            assignedTasks.forEach(task => {
                if (!tasksWithLogs.has(task.id)) {
                    const proj = projects.find(p => p.id === task.projectId);
                    const res = resources.find(r => r.id === task.resourceId);

                    let dummyReallocStr = "";
                    if (task.reallocatedToId && task.reallocatedToId !== task.resourceId) {
                        const targetRes = resources.find(r => r.id === task.reallocatedToId);
                        dummyReallocStr = "Reallocated To: " + (targetRes ? targetRes.name : "Unknown");
                    }

                    enriched.push({
                        id: "dummy_" + task.id,
                        date: "",
                        hours: 0,
                        isBillable: true,
                        nonBillableType: "",
                        description: "",
                        employeeId: task.resourceId,
                        employeeName: res ? res.name : task.resourceId,
                        wbsId: task.id,
                        taskName: task.name,
                        phaseName: task.phaseName,
                        projectId: task.projectId,
                        projectName: proj ? proj.name : task.projectId,
                        status: task.status || "Not Started",
                        reallocationStatusText: dummyReallocStr,
                        ticketId: "",
                        ticketNo: "",
                        ticketDescription: ""
                    });
                }
            });

            // Add dummy rows for assigned tickets
            const ticketsWithLogs = new Set(enriched.filter(log => log.ticketId).map(log => log.ticketId));
            const assignedTickets = tickets.filter(t => t.resourceId);

            assignedTickets.forEach(ticket => {
                if (!ticketsWithLogs.has(ticket.id)) {
                    const proj = projects.find(p => p.id === ticket.projectId);
                    const res = resources.find(r => r.id === ticket.resourceId);

                    const dummyTicketReallocStr = this._getTicketAssignmentStatusForResource(ticket, ticket.resourceId).reallocationText;
                    const aActiveForTicket = ticketAssignments.filter(a => a.ticketId === ticket.id && a.status !== 'Removed');
                    const aDummyEmployeeIds = aActiveForTicket.length > 0 ? aActiveForTicket.map(a => a.resourceId) : (ticket.resourceId ? [ticket.resourceId] : []);

                    enriched.push({
                        id: "dummy_ticket_" + ticket.id,
                        date: "",
                        hours: 0,
                        isBillable: true,
                        nonBillableType: "",
                        description: "",
                        employeeId: ticket.resourceId,
                        employeeIds: aDummyEmployeeIds,
                        employeeName: ticket.assignmentNames || (res ? res.name : ticket.resourceId),
                        wbsId: "",
                        taskName: "",
                        phaseName: "",
                        projectId: ticket.projectId,
                        projectName: proj ? proj.name : ticket.projectId,
                        status: ticket.status || "Not Started",
                        reallocationStatusText: dummyTicketReallocStr,
                        ticketId: ticket.id,
                        ticketNo: ticket.ticketNo,
                        ticketDescription: ticket.description || "",
                        avgHoursPerEmployee: mAvgHoursByTicket[ticket.id] === undefined ? null : mAvgHoursByTicket[ticket.id]
                    });
                }
            });

            // Apply filters
            if (filters.projectId) {
                enriched = enriched.filter(ts => ts.projectId === filters.projectId);
            }
            if (filters.employeeId) {
                enriched = enriched.filter(ts => ts.employeeIds ? ts.employeeIds.indexOf(filters.employeeId) !== -1 : ts.employeeId === filters.employeeId);
            }
            if (filters.status) {
                enriched = enriched.filter(ts => ts.status === filters.status);
            }

            // Sort by date descending
            enriched.sort((a, b) => {
                if (!a.date) return 1;
                if (!b.date) return -1;
                return b.date.localeCompare(a.date);
            });

            oModel.setProperty("/timesheetsForDisplay", enriched);

            // Debug: Reporting Data table columns/data check
            console.groupCollapsed("[Reporting Data] Table Data Check");
            console.log("Filters:", filters);
            console.log("Input WorkLogs rows:", workLogs.length);
            console.log("Output timesheetsForDisplay rows:", enriched.length);
            console.table(
                enriched.slice(0, 15).map(function (row) {
                    return {
                        Date: row.date || "",
                        Employee: row.employeeName || "",
                        Project: row.projectName || "NA",
                        "Raw Ticket ID": (workLogs.find(wl => String(wl.id) === String(row.id)) || {}).ticket_ID || "",
                        "Raw WBS ID": (workLogs.find(wl => String(wl.id) === String(row.id)) || {}).wbs_ID || "",
                        "Ticket No": row.ticketNo || "",
                        "Ticket Description": row.ticketDescription || "",
                        Task: row.taskName || "NA",
                        Reallocation: row.reallocationStatusText || "",
                        Status: row.status || "",
                        Hours: row.hours || 0,
                        Billable: row.isBillable ? "Yes" : "No",
                        "NB Category": row.nonBillableType || "",
                        Notes: row.description || ""
                    };
                })
            );
            console.groupEnd();

            // Compute KPIs (only summing actual numbers)
            const totalHours = enriched.reduce((s, ts) => s + (parseFloat(ts.hours) || 0), 0);
            const nonBillableHours = enriched.filter(ts => ts.id && !ts.id.startsWith("dummy_") && !ts.isBillable).reduce((s, ts) => s + (parseFloat(ts.hours) || 0), 0);
            const billableHours = enriched.filter(ts => ts.id && !ts.id.startsWith("dummy_") && ts.isBillable).reduce((s, ts) => s + (parseFloat(ts.hours) || 0), 0);
            const activeEntriesCount = enriched.filter(ts => ts.id && !ts.id.startsWith("dummy_")).length;

            oModel.setProperty("/timesheetSummary", {
                activeEntries: activeEntriesCount,
                totalDisplayedEntries: enriched.length,
                totalHours: Math.round(totalHours * 100) / 100,
                billableHours: Math.round(billableHours * 100) / 100,
                nonBillableHours: Math.round(nonBillableHours * 100) / 100
            });
        },

        onTimesheetFilterChange: function () {
            this._computeTimesheetData();
        },

        onClearTimesheetFilters: function () {
            this.getView().getModel().setProperty("/timesheetFilters", { projectId: "", employeeId: "", status: "" });
            this._computeTimesheetData();
        },



        onDeleteSingleWorkLog: function (oEvent) {
            const oItem = oEvent.getSource().getBindingContext().getObject();
            if (!oItem.id || oItem.id.startsWith("dummy_")) return;

            sap.m.MessageBox.confirm("Are you sure you want to delete this log entry? This action cannot be undone.", {
                title: "Delete Work Log",
                onClose: async (sAction) => {
                    if (sAction === sap.m.MessageBox.Action.OK) {
                        try {
                            const oODataModel = this._getODataModel();
                            const oListBinding = oODataModel.bindList("/WorkLogs");
                            const aContexts = await oListBinding.requestContexts(0, 5000);
                            const oCtx = aContexts.find(c => {
                                const obj = c.getObject();
                                return obj && (obj.ID === oItem.id || obj.id === oItem.id);
                            });

                            if (oCtx && oCtx.delete) {
                                oCtx.delete(BATCH_GROUP);
                                await oODataModel.submitBatch(BATCH_GROUP);
                                sap.m.MessageToast.show("Work log entry deleted permanently");
                                await this._loadBackendData();
                            }
                        } catch (e) {
                            console.error("Error deleting log", e);
                            sap.m.MessageToast.show("Failed to delete log entry");
                        }
                    }
                }
            });
        },

        onDeleteAllWorkLogs: function () {
            sap.m.MessageBox.warning("WARNING: You are about to permanently delete EVERY single work log in the database. Are you absolutely sure?", {
                title: "Delete ALL Logs",
                actions: [sap.m.MessageBox.Action.DELETE, sap.m.MessageBox.Action.CANCEL],
                emphasizedAction: sap.m.MessageBox.Action.CANCEL,
                onClose: async (sAction) => {
                    if (sAction === sap.m.MessageBox.Action.DELETE) {
                        try {
                            const oODataModel = this._getODataModel();
                            const oListBinding = oODataModel.bindList("/WorkLogs");
                            const aContexts = await oListBinding.requestContexts(0, 5000);

                            let count = 0;
                            aContexts.forEach(c => {
                                if (c && c.delete) {
                                    c.delete(BATCH_GROUP);
                                    count++;
                                }
                            });

                            if (count > 0) {
                                await oODataModel.submitBatch(BATCH_GROUP);
                                sap.m.MessageToast.show(`Successfully deleted all ${count} log entries`);
                                await this._loadBackendData();
                            } else {
                                sap.m.MessageToast.show("No entries to delete");
                            }
                        } catch (e) {
                            console.error("Error deleting all logs", e);
                            sap.m.MessageToast.show("Failed to wipe database entries");
                        }
                    }
                }
            });
        },

        // ============================================================================
        // SECTION 16. Tickets Allocation — Multi-Assignee, Status & CRUD
        // ============================================================================
        // --- Tickets Allocation Logic ---
        _computeTicketsForSelectedProject: function () {
            const oModel = this.getView().getModel();
            const sProjectId = oModel.getProperty("/ticketsSelectedProjectId");
            const aTickets = oModel.getProperty("/tickets") || [];
            // Show nothing until a project is chosen — this screen is meant to be scoped to one
            // project at a time, not a cross-project dump of every ticket.
            const aFiltered = sProjectId ? aTickets.filter(t => t.projectId === sProjectId) : [];
            oModel.setProperty("/ticketsForSelectedProject", aFiltered);
        },

        onTicketsProjectFilterChange: function () {
            this._computeTicketsForSelectedProject();
        },

        // Builds one row per known resource, all unchecked — the starting point for a new ticket's
        // assignee checklist (see AddTicket.fragment.xml / EditTicket.fragment.xml "Assignees" section).
        _buildBlankAssigneesList: function () {
            const aResources = this.getView().getModel().getProperty("/resources") || [];
            return aResources.map(r => ({ resourceId: r.id, resourceName: r.name, checked: false, percent: "", reassignedToId: "" }));
        },

        // Same shape, but pre-checked/pre-filled from an existing ticket's TicketAssignments rows.
        // Falls back to the ticket's legacy single resourceId/onBehalfOfId (pre-checked at 100%) when
        // the ticket has no TicketAssignments rows yet — i.e. it predates this feature or was imported.
        _buildAssigneesListForTicket: function (oTicket) {
            const oModel = this.getView().getModel();
            const aResources = oModel.getProperty("/resources") || [];
            const aTicketAssignments = oModel.getProperty("/ticketAssignments") || [];
            const aActive = aTicketAssignments.filter(a => a.ticketId === oTicket.id && a.status !== 'Removed');
            const iPlannedHours = parseInt(oTicket.hours, 10) || 0;

            if (aActive.length > 0) {
                return aResources.map(r => {
                    const a = aActive.find(x => x.resourceId === r.id);
                    return {
                        resourceId: r.id,
                        resourceName: r.name,
                        checked: !!a,
                        // Prefer the exactly-entered percent; only re-derive it from the rounded
                        // hours (lossy) for legacy rows saved before the percent field existed.
                        percent: a ? (a.percent != null ? a.percent : (iPlannedHours > 0 ? Math.round((a.hours / iPlannedHours) * 100) : 0)) : "",
                        reassignedToId: a ? (a.reassignedToId || "") : ""
                    };
                });
            }

            return aResources.map(r => ({
                resourceId: r.id,
                resourceName: r.name,
                checked: r.id === oTicket.resourceId,
                percent: r.id === oTicket.resourceId ? 100 : "",
                reassignedToId: r.id === oTicket.resourceId ? (oTicket.onBehalfOfId || "") : ""
            }));
        },

        // Validates an assignee checklist before save: at least one checked, and the checked rows'
        // Share % values must add up to 100. Returns the checked rows on success, or null + a toast.
        _validateAndCollectAssignees: function (aAssignees) {
            const aChecked = (aAssignees || []).filter(a => a.checked);
            if (aChecked.length === 0) {
                MessageToast.show("Please check at least one assignee.");
                return null;
            }
            const iTotalPercent = aChecked.reduce((s, a) => s + (parseFloat(a.percent) || 0), 0);
            if (Math.round(iTotalPercent) !== 100) {
                MessageToast.show("Assignee shares must total 100% (currently " + Math.round(iTotalPercent) + "%).");
                return null;
            }
            return aChecked;
        },

        // Keeps the per-resource "checked" flags in the assignees list (which drives the
        // Share %/Reassign rows and save validation) in sync with the MultiComboBox's current
        // selection at the given base path ("/newTicket" or "/editTicket"). Takes the selected
        // ids straight from the control (not the model's "assigneeIds" property) because the
        // two-way binding sync of selectedKeys back to the model lags a tick behind the
        // selectionChange event — reading from the model here showed last selection's state
        // instead of the current one (e.g. only the previously picked person's Share % row).
        //
        // Also rebuilds "selectedAssignees" as a brand-new array (same underlying row objects,
        // so the Share %/Reassign inputs still two-way-bind back into "assignees" correctly) for
        // the Share %/Reassign list to bind to directly. A declarative XML `filters:` binding on
        // "assignees" was tried first but didn't reliably re-run when "checked" changed in place;
        // handing the list a fresh, already-filtered array on every change is what actually
        // updates instantly.
        _syncAssigneesFromSelectedIds: function (sBasePath, aIds) {
            const oModel = this.getView().getModel();
            const aAssignees = oModel.getProperty(sBasePath + "/assignees") || [];
            aAssignees.forEach(a => { a.checked = aIds.indexOf(a.resourceId) !== -1; });
            oModel.setProperty(sBasePath + "/assignees", aAssignees);
            oModel.setProperty(sBasePath + "/assigneeIds", aIds);
            oModel.setProperty(sBasePath + "/selectedAssignees", aAssignees.filter(a => a.checked));
        },

        onNewTicketAssigneesChange: function (oEvent) {
            this._syncAssigneesFromSelectedIds("/newTicket", oEvent.getSource().getSelectedKeys());
        },

        onEditTicketAssigneesChange: function (oEvent) {
            this._syncAssigneesFromSelectedIds("/editTicket", oEvent.getSource().getSelectedKeys());
        },

        // Returns a ticket's assignment status for one specific employee: whether they're an
        // assignee at all, whether they can still log time against it (false if their share was
        // handed off to someone else), and reallocation text to display for them. Backed by
        // TicketAssignments; falls back to the ticket's legacy single resource/onBehalfOf fields
        // when it has no TicketAssignments rows (predates this feature, or was imported).
        _getTicketAssignmentStatusForResource: function (ticket, resourceId) {
            const oModel = this.getView().getModel();
            const aTicketAssignments = oModel.getProperty("/ticketAssignments") || [];
            const aActive = aTicketAssignments.filter(a => a.ticketId === ticket.id && a.status !== 'Removed');

            if (aActive.length > 0) {
                const myRow = aActive.find(a => a.resourceId === resourceId);
                const reassignedToMeRow = aActive.find(a => a.reassignedToId === resourceId);

                if (myRow && myRow.reassignedToId) {
                    return { isAssigned: true, canLog: false, reallocationText: "Re-assigned to: " + (myRow.reassignedToName || "Unknown") };
                }
                if (reassignedToMeRow) {
                    return { isAssigned: true, canLog: true, reallocationText: "Re-assigned from: " + (reassignedToMeRow.resourceName || "Unknown") };
                }
                if (myRow) {
                    return { isAssigned: true, canLog: true, reallocationText: "" };
                }
                return { isAssigned: false, canLog: false, reallocationText: "" };
            }

            // Legacy fallback: ticket-level resource/onBehalfOf fields
            if (ticket.onBehalfOfId === resourceId && ticket.resourceId !== resourceId) {
                return { isAssigned: true, canLog: true, reallocationText: "Re-assigned from: " + (ticket.resourceName || "Unknown") };
            }
            if (ticket.resourceId === resourceId && ticket.onBehalfOfId && ticket.onBehalfOfId !== resourceId) {
                return { isAssigned: true, canLog: false, reallocationText: "Re-assigned to: " + (ticket.onBehalfOfName || "Unknown") };
            }
            if (ticket.resourceId === resourceId || ticket.onBehalfOfId === resourceId) {
                return { isAssigned: true, canLog: true, reallocationText: "" };
            }
            return { isAssigned: false, canLog: false, reallocationText: "" };
        },

        // Returns the TicketAssignments row that ONE employee currently does the work under for a
        // ticket: their own row if it hasn't been handed off, or the row someone else reassigned to
        // them. This is the row their Start/Pause/Complete actions should update. Returns undefined
        // for legacy tickets with no TicketAssignments rows (single resource/onBehalfOf fields only).
        _findMyTicketAssignmentRow: function (ticket, resourceId) {
            const oModel = this.getView().getModel();
            const aTicketAssignments = oModel.getProperty("/ticketAssignments") || [];
            const aActive = aTicketAssignments.filter(a => a.ticketId === ticket.id && a.status !== 'Removed');
            return aActive.find(a => a.reassignedToId === resourceId) ||
                aActive.find(a => a.resourceId === resourceId && !a.reassignedToId);
        },

        // True once ANY active assignee on the ticket has recorded real progress of their own,
        // i.e. per-assignee tracking is actually in use for this ticket rather than every row
        // still sitting at the untouched "Not Started" default.
        _ticketHasRecordedProgress: function (ticket) {
            const aTicketAssignments = this.getView().getModel().getProperty("/ticketAssignments") || [];
            return aTicketAssignments.some(a =>
                a.ticketId === ticket.id && a.status !== 'Removed' &&
                a.progress && a.progress !== "Not Started");
        },

        // One employee's own Not Started/Working/Paused/Completed progress on a ticket — from their
        // TicketAssignments row's `progress`, not the ticket's shared `status`, so one assignee
        // finishing doesn't show as Completed for every other assignee.
        //
        // The ticket's own status is used only as a fallback for tickets where per-assignee progress
        // was never recorded (no assignment rows at all, or rows predating this field / recreated by
        // re-saving the Edit Ticket dialog) — otherwise a ticket already marked Completed would show
        // as Not Started. Crucially that fallback stops as soon as ANY assignee records progress:
        // past that point a row reading "Not Started" is genuine, and falling back would wrongly
        // show "Working" to someone who has not started just because a co-assignee did.
        _getEmployeeTicketProgress: function (ticket, resourceId) {
            const oRow = this._findMyTicketAssignmentRow(ticket, resourceId);
            if (!oRow) return ticket.status || "Not Started";
            if (oRow.progress && oRow.progress !== "Not Started") return oRow.progress;
            if (this._ticketHasRecordedProgress(ticket)) return "Not Started";
            return ticket.status || "Not Started";
        },

        // True when this employee may still log work against the ticket: they are an assignee whose
        // share hasn't been handed off to someone else, AND they haven't already completed their own
        // share. Without the second check a completed ticket stayed selectable in Manual Log Work,
        // so the same work could be logged over and over, inflating Time Worked into false Overtime.
        _canEmployeeLogOnTicket: function (ticket, resourceId) {
            if (!this._getTicketAssignmentStatusForResource(ticket, resourceId).canLog) return false;
            return this._getEmployeeTicketProgress(ticket, resourceId) !== "Completed";
        },

        // The ticket's overall status, derived from every active assignee's own progress: Completed
        // only once ALL of them are Completed; Working ("in progress") as soon as any one of them has
        // started, even if others are still Not Started; otherwise Not Started. Falls back to the
        // ticket's own status for legacy tickets with no TicketAssignments rows (single assignee).
        _getTicketAggregateStatus: function (ticket) {
            const oModel = this.getView().getModel();
            const aTicketAssignments = oModel.getProperty("/ticketAssignments") || [];
            const aActive = aTicketAssignments.filter(a => a.ticketId === ticket.id && a.status !== 'Removed');
            // No rows, or rows that never recorded progress: the ticket's own status is the only
            // real information available — deriving from all-default rows would wrongly downgrade
            // an already-Completed ticket back to Not Started.
            if (aActive.length === 0 || !this._ticketHasRecordedProgress(ticket)) {
                return ticket.status || "Not Started";
            }
            const aProgress = aActive.map(a => a.progress || "Not Started");
            if (aProgress.every(p => p === "Completed")) return "Completed";
            if (aProgress.some(p => p !== "Not Started")) return "Working";
            return "Not Started";
        },

        onOpenAddTicketDialog: function () {
            const oModel = this.getView().getModel();
            const sProjectId = oModel.getProperty("/ticketsSelectedProjectId") || "";
            const project = sProjectId ? (oModel.getProperty("/projects") || []).find(p => p.id === sProjectId) : null;
            const aResources = oModel.getProperty("/resources") || [];

            oModel.setProperty("/newTicket", { date: this._formatDateForOData(new Date()), projectId: sProjectId, priority: "Medium", module: "", ticketNo: "", description: "", hours: "", assignees: this._buildBlankAssigneesList(), assigneeIds: [], selectedAssignees: [] });
            oModel.setProperty("/ticketModulesForSelectedProject", this._getTicketModulesForProject(project));
            oModel.setProperty("/reassignTargetOptions", [{ id: "", name: "-- None --" }].concat(aResources));

            if (!this._oAddTicketDialog) {
                this.loadFragment({
                    name: "projectmanagement.view.fragments.AddTicket"
                }).then(function (oDialog) {
                    this._oAddTicketDialog = oDialog;
                    this.getView().addDependent(this._oAddTicketDialog);
                    this._oAddTicketDialog.open();
                }.bind(this));
            } else {
                this._oAddTicketDialog.open();
            }
        },

        // Returns the list of valid ticket module names for a project, from its
        // ProjectRoles ("Required Modules") list.
        _getTicketModulesForProject: function (project) {
            if (!project) return [];
            return project.requiredRoles ? project.requiredRoles.map(r => r.role) : [];
        },

        onTicketAddProjectChange: function (oEvent) {
            const oModel = this.getView().getModel();
            const sProjectId = oEvent.getSource().getSelectedKey();
            const projects = oModel.getProperty("/projects") || [];
            const project = projects.find(p => p.id === sProjectId);

            oModel.setProperty("/ticketModulesForSelectedProject", this._getTicketModulesForProject(project));
            oModel.setProperty("/newTicket/module", "");
        },

        onCloseAddTicketDialog: function () {
            if (this._oAddTicketDialog) {
                this._oAddTicketDialog.close();
            }
        },

        onEditTicket: function (oEvent) {
            const oContext = oEvent.getSource().getBindingContext();
            const oTicket = oContext.getObject();
            const oModel = this.getView().getModel();
            const sTicketId = oTicket.id || oTicket.ID;
            const aResources = oModel.getProperty("/resources") || [];
            const aAssignees = this._buildAssigneesListForTicket(oTicket);

            oModel.setProperty("/editTicket", {
                id: sTicketId,
                date: oTicket.date,
                projectId: oTicket.projectId,
                module: oTicket.module,
                ticketNo: oTicket.ticketNo,
                description: oTicket.description,
                hours: oTicket.hours,
                priority: oTicket.priority,
                status: oTicket.status,
                assignees: aAssignees,
                assigneeIds: aAssignees.filter(a => a.checked).map(a => a.resourceId),
                selectedAssignees: aAssignees.filter(a => a.checked)
            });
            oModel.setProperty("/reassignTargetOptions", [{ id: "", name: "-- None --" }].concat(aResources));

            const projects = oModel.getProperty("/projects") || [];
            const project = projects.find(p => p.id === oTicket.projectId);
            oModel.setProperty("/ticketModulesForSelectedProject", this._getTicketModulesForProject(project));

            if (!this._oEditTicketDialog) {
                this.loadFragment({
                    name: "projectmanagement.view.fragments.EditTicket"
                }).then(function (oDialog) {
                    this._oEditTicketDialog = oDialog;
                    this.getView().addDependent(this._oEditTicketDialog);
                    this._oEditTicketDialog.open();
                }.bind(this));
            } else {
                this._oEditTicketDialog.open();
            }
        },

        onEditTicketProjectChange: function (oEvent) {
            const oModel = this.getView().getModel();
            const sProjectId = oEvent.getSource().getSelectedKey();
            const projects = oModel.getProperty("/projects") || [];
            const project = projects.find(p => p.id === sProjectId);

            oModel.setProperty("/ticketModulesForSelectedProject", this._getTicketModulesForProject(project));
            oModel.setProperty("/editTicket/module", "");
        },

        onCloseEditTicketDialog: function () {
            if (this._oEditTicketDialog) {
                this._oEditTicketDialog.close();
            }
        },

        onSaveEditTicket: async function () {
            const oModel = this.getView().getModel();
            const t = oModel.getProperty("/editTicket");

            if (!t.projectId || !t.module || !t.ticketNo || !t.description || !t.date) {
                sap.m.MessageToast.show("Please fill all required fields");
                return;
            }
            const aCheckedAssignees = this._validateAndCollectAssignees(t.assignees);
            if (!aCheckedAssignees) return;

            const oODataModel = this._getODataModel();
            try {
                // We use standard context binding for updating entities
                const oListBinding = oODataModel.bindList("/Tickets");
                const aContexts = await oListBinding.requestContexts(0, 5000);
                const oCtx = aContexts.find(c => {
                    const obj = c.getObject();
                    return obj && (obj.ID === t.id || obj.id === t.id);
                });

                if (oCtx) {
                    const iPlannedHours = parseInt(t.hours, 10) || 0;

                    oCtx.setProperty("project_ID", t.projectId);
                    oCtx.setProperty("date", this._formatDateForOData(t.date));
                    oCtx.setProperty("module", t.module);
                    oCtx.setProperty("ticketNo", t.ticketNo);
                    oCtx.setProperty("description", t.description);
                    oCtx.setProperty("resource_ID", aCheckedAssignees[0].resourceId);
                    oCtx.setProperty("onBehalfOf_ID", null);
                    oCtx.setProperty("hours", iPlannedHours);
                    oCtx.setProperty("priority", t.priority);
                    oCtx.setProperty("status", t.status);

                    // Replace this ticket's assignments: delete existing rows, recreate from the checklist.
                    // Carry each resource's own progress forward by resourceId so re-saving the dialog
                    // (e.g. to tweak Share % or reassign someone) doesn't reset everyone back to Not Started.
                    const aExistingAssignments = await this._loadTicketAssignmentsForTicket(oODataModel, t.id);
                    const mPrevProgressByResource = {};
                    aExistingAssignments.forEach(oAssignCtx => {
                        const o = oAssignCtx.getObject ? oAssignCtx.getObject() : {};
                        if (o.resource_ID) mPrevProgressByResource[o.resource_ID] = o.progress;
                    });
                    for (const oAssignCtx of aExistingAssignments) {
                        if (oAssignCtx.delete) {
                            oAssignCtx.delete(BATCH_GROUP);
                        }
                    }
                    for (const a of aCheckedAssignees) {
                        const fPercent = parseFloat(a.percent) || 0;
                        this._createEntry(oODataModel, "/TicketAssignments", {
                            ticket_ID: t.id,
                            resource_ID: a.resourceId,
                            hours: Math.round(iPlannedHours * fPercent / 100),
                            percent: fPercent,
                            reassignedTo_ID: a.reassignedToId || null,
                            status: "Active",
                            progress: mPrevProgressByResource[a.resourceId] || "Not Started"
                        });
                    }

                    await oODataModel.submitBatch(BATCH_GROUP);
                    sap.m.MessageToast.show("Ticket updated successfully");
                    this.onCloseEditTicketDialog();
                    await this._loadBackendData();
                } else {
                     sap.m.MessageToast.show("Ticket not found for update.");
                }
            } catch (e) {
                console.error("Error updating ticket", e);
                sap.m.MessageToast.show("Failed to update ticket");
            }
        },

        onSaveTicket: async function () {
            const oModel = this.getView().getModel();
            const oNewTicket = Object.assign({}, oModel.getProperty("/newTicket"));

            if (!oNewTicket.date || !oNewTicket.module || !oNewTicket.ticketNo || !oNewTicket.description || !oNewTicket.projectId || !oNewTicket.priority) {
                MessageToast.show("Please fill all required fields");
                return;
            }
            const aCheckedAssignees = this._validateAndCollectAssignees(oNewTicket.assignees);
            if (!aCheckedAssignees) return;

            try {
                const oODataModel = this._getODataModel();
                const sNewTicketId = this._generateUuid();
                const iPlannedHours = parseInt(oNewTicket.hours, 10) || 0;
                const oPayload = {
                    ID: sNewTicketId,
                    project_ID: oNewTicket.projectId,
                    date: oNewTicket.date,
                    module: oNewTicket.module,
                    ticketNo: oNewTicket.ticketNo,
                    description: oNewTicket.description,
                    priority: oNewTicket.priority,
                    hours: iPlannedHours,
                    status: 'Not Started',
                    resource_ID: aCheckedAssignees[0].resourceId
                };

                this._createEntry(oODataModel, "/Tickets", oPayload);

                for (const a of aCheckedAssignees) {
                    const fPercent = parseFloat(a.percent) || 0;
                    this._createEntry(oODataModel, "/TicketAssignments", {
                        ticket_ID: sNewTicketId,
                        resource_ID: a.resourceId,
                        hours: Math.round(iPlannedHours * fPercent / 100),
                        percent: fPercent,
                        reassignedTo_ID: a.reassignedToId || null,
                        status: "Active"
                    });
                }

                await oODataModel.submitBatch(BATCH_GROUP);

                MessageToast.show("Ticket saved successfully");
                this.onCloseAddTicketDialog();
                await this._loadBackendData();
            } catch (e) {
                console.error("Error saving ticket", e);
                MessageToast.show("Failed to save ticket");
            }
        },

        // --- Ticket Timer Handlers ---
        _updateTicketStatus: async function (ticket, sNewStatus, sResourceId) {
            const now = Date.now();
            const timeData = this._getTimeTrackingData();
            const tKey = "ticket_" + ticket.id;
            if (!timeData[tKey]) {
                timeData[tKey] = { workedHours: 0, startedAt: null };
            }

            if (sNewStatus === "Working") {
                timeData[tKey].startedAt = now;
            } else if (sNewStatus === "Paused" || sNewStatus === "Completed") {
                if (timeData[tKey].startedAt) {
                    const elapsed = (now - timeData[tKey].startedAt) / 3600000;
                    timeData[tKey].workedHours = (timeData[tKey].workedHours || 0) + elapsed;
                    timeData[tKey].startedAt = null;
                }
            }
            this._saveTimeTrackingData(timeData);

            const oModel = this.getView().getModel();
            const oODataModel = this._getODataModel();
            const resourceId = sResourceId || oModel.getProperty("/employeeSelectedResourceId");
            const oMyRow = this._findMyTicketAssignmentRow(ticket, resourceId);

            // The ticket's overall status shown to OTHER assignees/reports: for a multi-assignee
            // ticket this is derived from everyone's own progress (see _getTicketAggregateStatus),
            // not just set to whatever this one employee just did.
            let sAggregateStatus = sNewStatus;

            if (oMyRow) {
                oMyRow.progress = sNewStatus;
                oModel.setProperty("/ticketAssignments", [...(oModel.getProperty("/ticketAssignments") || [])]);
                sAggregateStatus = this._getTicketAggregateStatus(ticket);

                try {
                    const oAssignCtx = await this._findEntityContextById(oODataModel, "TicketAssignments", oMyRow.id);
                    if (oAssignCtx) {
                        // setProperty returns a Promise — it MUST be awaited. Previously its
                        // rejection escaped this try/catch as an unhandled rejection, so a failed
                        // write looked like success and progress silently stayed "Not Started".
                        await oAssignCtx.setProperty("progress", sNewStatus);
                        await oODataModel.submitBatch(BATCH_GROUP);
                    }
                } catch (e) {
                    console.error("Error updating assignment progress", e);
                    MessageToast.show("Failed to save your progress on this ticket");
                }
            }

            // Update local models: this employee's own card always reflects their own action;
            // the shared ticket record gets the aggregate.
            const employeeTickets = oModel.getProperty("/employeeTickets") || [];
            const empIdx = employeeTickets.findIndex(t => t.id === ticket.id);
            if (empIdx > -1) {
                employeeTickets[empIdx].status = sNewStatus;
                oModel.setProperty("/employeeTickets", [...employeeTickets]);
            }

            const allTickets = oModel.getProperty("/tickets") || [];
            const mainIdx = allTickets.findIndex(t => t.id === ticket.id);
            if (mainIdx > -1) {
                allTickets[mainIdx].status = sAggregateStatus;
                oModel.setProperty("/tickets", allTickets);
            }

            // Persist the ticket-level aggregate too, so anything still reading Tickets.status
            // directly (filters, KPI counts, dashboards) stays in sync.
            try {
                const oCtx = await this._findEntityContextById(oODataModel, "Tickets", ticket.id);
                if (oCtx) {
                    await oCtx.setProperty("status", sAggregateStatus);
                    await oODataModel.submitBatch(BATCH_GROUP);
                }
            } catch (e) {
                console.error("Error updating ticket status", e);
                MessageToast.show("Failed to save ticket status");
            }
            this._computeEmployeeTasks();
        },

        onTicketStart: function (oEvent) {
            const ticket = oEvent.getSource().getBindingContext().getObject();
            this._updateTicketStatus(ticket, "Working");
        },

        onTicketPause: function (oEvent) {
            const ticket = oEvent.getSource().getBindingContext().getObject();
            this._updateTicketStatus(ticket, "Paused");
        },

        onTicketStop: function (oEvent) {
            const ticket = oEvent.getSource().getBindingContext().getObject();
            sap.m.MessageBox.confirm("Do you want to log your work on this ticket?", {
                title: "Log Work",
                actions: [sap.m.MessageBox.Action.YES, sap.m.MessageBox.Action.NO],
                emphasizedAction: sap.m.MessageBox.Action.YES,
                onClose: (sAction) => {
                    if (sAction === sap.m.MessageBox.Action.YES) {
                        this._updateTicketStatus(ticket, "Paused");
                        this._startTicketLogWorkFlow(ticket);
                    } else {
                        this._updateTicketStatus(ticket, "Paused");
                    }
                }
            });
        },

        _startTicketLogWorkFlow: function (ticket) {
            const oModel = this.getView().getModel();

            const timeData = this._getTimeTrackingData();
            const tKey = "ticket_" + ticket.id;
            const unloggedHours = (timeData[tKey] && timeData[tKey].workedHours) ? timeData[tKey].workedHours : 0;
            const initialHours = unloggedHours > 0 ? (Math.round(unloggedHours * 100) / 100).toString() : "";

            const today = new Date();
            const todayStr = today.getFullYear() + "-" +
                String(today.getMonth() + 1).padStart(2, '0') + "-" +
                String(today.getDate()).padStart(2, '0');

            const activeEmployeeId = oModel.getProperty("/employeeSelectedResourceId");
            const resources = oModel.getProperty("/resources") || [];
            const activeEmp = resources.find(r => r.id === activeEmployeeId);

            oModel.setProperty("/newWorkLog", {
                ticketId: ticket.id,
                ticketNo: ticket.ticketNo,
                ticketDescription: ticket.description || "",
                taskName: ticket.ticketNo + " - " + (ticket.description || "").substring(0, 60),
                projectName: ticket.projectName,
                projectId: ticket.projectId,
                employeeId: activeEmployeeId,
                employeeName: activeEmp ? activeEmp.name : activeEmployeeId,
                date: todayStr,
                hours: initialHours,
                isBillable: true,
                nonBillableType: "",
                description: ""
            });

            this._openDialog("LogWork");
        },

        onTicketEditDialog: function (oEvent) {
            const ticket = oEvent.getSource().getBindingContext().getObject();
            const oModel = this.getView().getModel();

            const workLogs = oModel.getProperty("/workLogs") || [];
            const employeeId = oModel.getProperty("/employeeSelectedResourceId");
            const existingLogs = workLogs.filter(wl => wl.ticket_ID === ticket.id && wl.employee_ID === employeeId);
            existingLogs.sort((a, b) => new Date(b.date) - new Date(a.date));
            const latestLog = existingLogs[0];

            const editObj = {
                id: ticket.id,
                isTicket: true,
                name: ticket.ticketNo,
                projectName: ticket.projectName,
                ticketDescription: ticket.description || "",
                logHours: latestLog ? latestLog.hours : "",
                logDescription: latestLog ? latestLog.description : "",
                existingLogId: latestLog ? (latestLog.ID || latestLog.id) : null
            };

            oModel.setProperty("/editingEmployeeTask", editObj);
            this._openDialog("EditEmployeeTask");
        },

        onDeleteTicket: async function (oEvent) {
            const oItem = oEvent.getSource().getParent();
            const sPath = oItem.getBindingContext().getPath();
            const oModel = this.getView().getModel();
            const oTicket = oModel.getProperty(sPath);

            if (!oTicket || !oTicket.id) {
                // Fallback for local-only tickets (e.g. imported but not yet persisted).
                // Filter by object identity rather than parsing the row index from sPath,
                // since sPath is relative to whichever array the table is currently bound
                // to (/ticketsForSelectedProject when a project filter is active), not /tickets.
                const aTickets = oModel.getProperty("/tickets") || [];
                oModel.setProperty("/tickets", aTickets.filter(t => t !== oTicket));
                this._computeTicketsForSelectedProject();
                oModel.refresh(true);
                return;
            }

            try {
                const oODataModel = this._getODataModel();
                const oBinding = oODataModel.bindContext("/Tickets(" + oTicket.id + ")");
                await oBinding.requestObject();
                const oContext = oBinding.getBoundContext();
                oContext.delete(BATCH_GROUP);
                await oODataModel.submitBatch(BATCH_GROUP);
                MessageToast.show("Ticket deleted");
                await this._loadBackendData();
            } catch (e) {
                console.error("Error deleting ticket", e);
                MessageToast.show("Failed to delete ticket");
            }
        },

        // ============================================================================
        // SECTION 17. Tickets Excel/CSV Import, Mapping & Reconciliation
        // ============================================================================
        onImportTicketsCSV: function () {
            const sProjectId = this.getView().getModel().getProperty("/ticketsSelectedProjectId");
            if (!sProjectId) {
                MessageToast.show("Please select a project to import tickets into first.");
                return;
            }
            if (!this._getTicketImportMappingForProject(sProjectId)) {
                MessageToast.show("This project doesn't have a ticket import mapping set up yet. Set one up in Edit Project → Ticket Import Mapping first.");
                return;
            }

            this.byId("ticketsExcelFileUploader").clear();
            // Programmatically trigger the hidden file uploader
            var oUploader = this.byId("ticketsExcelFileUploader");
            var oInput = oUploader ? oUploader.getFocusDomRef() : null;
            if (oInput) {
                oInput.click();
            } else {
                // Fallback for hidden uploader
                var oTempInput = document.createElement("input");
                oTempInput.type = "file";
                oTempInput.accept = ".xlsx,.xls,.csv";
                oTempInput.style.display = "none";
                document.body.appendChild(oTempInput);
                var that = this;
                oTempInput.onchange = function (e) {
                    var file = e.target.files[0];
                    if (file) that.onImportTicketsExcelFile({ getParameter: function () { return [file]; } });
                    document.body.removeChild(oTempInput);
                };
                oTempInput.click();
            }
        },

        onImportTicketsExcelFile: function (oEvent) {
            const oFile = oEvent.getParameter("files") && oEvent.getParameter("files")[0];
            if (!oFile) {
                MessageToast.show("No file selected.");
                return;
            }

            const sProjectId = this.getView().getModel().getProperty("/ticketsSelectedProjectId");
            const oMapping = this._getTicketImportMappingForProject(sProjectId);
            if (!oMapping) {
                MessageToast.show("This project doesn't have a ticket import mapping set up yet. Set one up in Edit Project → Ticket Import Mapping first.");
                return;
            }

            this._loadXLSXLibrary().then((XLSX) => {
                const reader = new FileReader();
                reader.onload = (e) => {
                    try {
                        const data = new Uint8Array(e.target.result);
                        const workbook = XLSX.read(data, { type: 'array' });
                        const firstSheetName = workbook.SheetNames[0];
                        const worksheet = workbook.Sheets[firstSheetName];
                        const json = XLSX.utils.sheet_to_json(worksheet, { raw: false, dateNF: "yyyy-mm-dd", defval: "" });

                        if (json && json.length > 0) {
                            this._checkImportDiscrepancies(json, oMapping, sProjectId);
                        } else {
                            MessageToast.show("The file is empty or could not be parsed.");
                        }
                    } catch (error) {
                        sap.m.MessageBox.error("Error reading file. Ensure it's a valid Excel or CSV file.");
                        console.error("Parse error:", error);
                    }
                };
                reader.readAsArrayBuffer(oFile);
            }).catch(err => {
                MessageToast.show("Parsing library load failed.");
                console.error(err);
            });
        },

        // Scans a freshly parsed ticket import file for modules/employee names that don't already
        // belong to this project. If any are found, opens a confirmation dialog before importing;
        // otherwise imports immediately (unchanged fast path).
        _checkImportDiscrepancies: function (aRows, oMapping, sProjectId) {
            const oModel = this.getView().getModel();
            const aProjects = oModel.getProperty("/projects") || [];
            const oProject = aProjects.find(p => p.id === sProjectId);
            const aResources = oModel.getProperty("/resources") || [];
            const aKnownModules = this._getTicketModulesForProject(oProject).map(m => (m || "").toLowerCase().trim());

            const mUnmatchedModules = new Map();
            const mUnmatchedNames = new Map();

            aRows.forEach((row) => {
                const ticketNo = this._getMappedValue(row, oMapping.ticketNo);
                const desc = this._getMappedValue(row, oMapping.description);
                if (!ticketNo && !desc) return;

                const module = this._getMappedValue(row, oMapping.module);
                const resourceStr = this._getMappedValue(row, oMapping.resource);
                const onBehalfStr = this._getMappedValue(row, oMapping.onBehalfOf);

                if (module && aKnownModules.indexOf(module.toLowerCase().trim()) === -1) {
                    mUnmatchedModules.set(module.toLowerCase().trim(), module);
                }
                [resourceStr, onBehalfStr].forEach((sName) => {
                    if (!sName) return;
                    const sKey = sName.toLowerCase().trim();
                    const bMatches = aResources.some(r => r.name && r.name.toLowerCase().trim() === sKey);
                    if (!bMatches) {
                        mUnmatchedNames.set(sKey, sName);
                    }
                });
            });

            if (mUnmatchedModules.size === 0 && mUnmatchedNames.size === 0) {
                this._processImportedTickets(aRows, oMapping);
                return;
            }

            oModel.setProperty("/importReconcile/pending", { rows: aRows, mapping: oMapping, projectId: sProjectId });
            oModel.setProperty("/importReconcile/modules", Array.from(mUnmatchedModules.values()).map(m => ({ module: m, add: true })));
            oModel.setProperty("/importReconcile/employees", Array.from(mUnmatchedNames.values()).map(n => ({ name: n, resourceId: "" })));
            oModel.setProperty("/importReconcile/resourceOptions", [{ id: "", name: "-- Skip --" }].concat(aResources));

            if (!this._oImportReconcileDialog) {
                this.loadFragment({
                    name: "projectmanagement.view.fragments.ImportReconcile"
                }).then(function (oDialog) {
                    this._oImportReconcileDialog = oDialog;
                    this.getView().addDependent(this._oImportReconcileDialog);
                    this._oImportReconcileDialog.open();
                }.bind(this));
            } else {
                this._oImportReconcileDialog.open();
            }
        },

        onCancelImportReconcile: function () {
            if (this._oImportReconcileDialog) {
                this._oImportReconcileDialog.close();
            }
            const oModel = this.getView().getModel();
            oModel.setProperty("/importReconcile", { pending: null, modules: [], employees: [], resourceOptions: [] });
            MessageToast.show("Import cancelled.");
        },

        onConfirmImportReconcile: async function () {
            const oModel = this.getView().getModel();
            const oPending = oModel.getProperty("/importReconcile/pending");
            const aModules = oModel.getProperty("/importReconcile/modules") || [];
            const aEmployees = oModel.getProperty("/importReconcile/employees") || [];

            if (this._oImportReconcileDialog) {
                this._oImportReconcileDialog.close();
            }

            if (!oPending) {
                oModel.setProperty("/importReconcile", { pending: null, modules: [], employees: [], resourceOptions: [] });
                return;
            }

            const oODataModel = this._getODataModel();
            const aAllocations = oModel.getProperty("/allocations") || [];

            aModules.filter(m => m.add).forEach((m) => {
                this._createEntry(oODataModel, "/ProjectRoles", {
                    project_ID: oPending.projectId,
                    role: m.module,
                    count: 1
                });
            });

            const mResolvedNames = {};
            aEmployees.filter(e => e.resourceId).forEach((e) => {
                mResolvedNames[e.name.toLowerCase().trim()] = e.resourceId;
                const bAlreadyAllocated = aAllocations.some(a => a.projectId === oPending.projectId && a.resourceId === e.resourceId);
                if (!bAlreadyAllocated) {
                    // Backend requires Allocations.hours > 0 (project-manager-service.js); 1 is a
                    // nominal placeholder here, editable later via Allocate Resource.
                    this._createEntry(oODataModel, "/Allocations", {
                        project_ID: oPending.projectId,
                        resource_ID: e.resourceId,
                        role: "",
                        hours: 1
                    });
                }
            });

            oModel.setProperty("/importReconcile", { pending: null, modules: [], employees: [], resourceOptions: [] });

            try {
                await oODataModel.submitBatch(BATCH_GROUP);
            } catch (err) {
                // A failed request in an "$auto" group keeps retrying automatically until it's
                // explicitly discarded — without this, every later create/delete in the app would
                // silently queue behind it and fail the same way until the page is reloaded.
                oODataModel.resetChanges(BATCH_GROUP);
                MessageToast.show("Failed to save module/resource updates. Import cancelled.");
                console.error("Import reconcile batch error", err);
                return;
            }

            await this._processImportedTickets(oPending.rows, oPending.mapping, mResolvedNames);
        },

        // Reads this project's saved TicketImportTemplates row (set up from the Create/Edit Project
        // dialog) and returns it as a {date, module, ticketNo, ...} header map, or null if the project
        // has no mapping configured yet (or every field is blank).
        _getTicketImportMappingForProject: function (sProjectId) {
            const oModel = this.getView().getModel();
            const aTicketImportTemplates = oModel.getProperty("/ticketImportTemplates") || [];
            const oRow = aTicketImportTemplates.find(t => t.project_ID === sProjectId);
            if (!oRow) return null;

            const oMapping = {};
            let bHasAny = false;
            this._TICKET_IMPORT_FIELDS.forEach((oField) => {
                const sHeader = oRow[oField.headerField] || "";
                oMapping[oField.key] = sHeader;
                if (sHeader) bHasAny = true;
            });
            return bHasAny ? oMapping : null;
        },

        // Opens the header-mapping dialog from the Create/Edit Project dialog's "Ticket Import Mapping"
        // section, for a freshly parsed sample file's headers. Defaults each field to (a) this project's
        // already-drafted mapping if that header still exists in the new file, else (b) the legacy
        // alias-based guess, else (c) unmapped. Confirming only updates the /newProject draft — it's
        // persisted to TicketImportTemplates when the project itself is saved (see onSaveProject).
        _openTicketImportMappingDialogForProject: function (aHeaders) {
            const oModel = this.getView().getModel();
            const oDraft = oModel.getProperty("/newProject/ticketImportMapping") || {};

            const oMapping = {};
            this._TICKET_IMPORT_FIELDS.forEach((oField) => {
                const sSaved = oDraft[oField.key];
                oMapping[oField.key] = (sSaved && aHeaders.indexOf(sSaved) !== -1)
                    ? sSaved
                    : this._findColumnHeader(aHeaders, oField.aliases);
            });

            const aHeaderOptions = [{ key: "", text: "-- Not mapped --" }].concat(
                aHeaders.map((h) => ({ key: h, text: h }))
            );

            oModel.setProperty("/ticketImportMapping", oMapping);
            oModel.setProperty("/ticketImportHeaderOptions", aHeaderOptions);

            if (!this._oTicketImportMappingDialog) {
                this.loadFragment({
                    name: "projectmanagement.view.fragments.TicketImportMapping"
                }).then(function (oDialog) {
                    this._oTicketImportMappingDialog = oDialog;
                    this.getView().addDependent(this._oTicketImportMappingDialog);
                    this._oTicketImportMappingDialog.open();
                }.bind(this));
            } else {
                this._oTicketImportMappingDialog.open();
            }
        },

        onCancelTicketImportMapping: function () {
            if (this._oTicketImportMappingDialog) {
                this._oTicketImportMappingDialog.close();
            }
            const oModel = this.getView().getModel();
            oModel.setProperty("/ticketImportMapping", {});
            oModel.setProperty("/ticketImportHeaderOptions", []);
        },

        onConfirmTicketImportMapping: function () {
            const oModel = this.getView().getModel();
            const oMapping = oModel.getProperty("/ticketImportMapping") || {};

            if (this._oTicketImportMappingDialog) {
                this._oTicketImportMappingDialog.close();
            }

            oModel.setProperty("/newProject/ticketImportMapping", oMapping);
            MessageToast.show("Ticket import mapping saved. It will apply once you save this project.");

            oModel.setProperty("/ticketImportMapping", {});
            oModel.setProperty("/ticketImportHeaderOptions", []);
        },

        onUploadProjectTicketMapping: function () {
            const oUploader = this.byId("ticketImportMappingFileUploader");
            oUploader.clear();
            const oInput = oUploader.getFocusDomRef();
            if (oInput) {
                oInput.click();
            } else {
                // Fallback for hidden uploader (getFocusDomRef can return nothing when visible="false")
                const oTempInput = document.createElement("input");
                oTempInput.type = "file";
                oTempInput.accept = ".xlsx,.xls,.csv";
                oTempInput.style.display = "none";
                document.body.appendChild(oTempInput);
                const that = this;
                oTempInput.onchange = function (e) {
                    const file = e.target.files[0];
                    if (file) that.onProjectTicketMappingExcelFile({ getParameter: function () { return [file]; } });
                    document.body.removeChild(oTempInput);
                };
                oTempInput.click();
            }
        },

        onProjectTicketMappingExcelFile: function (oEvent) {
            const oFile = oEvent.getParameter("files") && oEvent.getParameter("files")[0];
            if (!oFile) {
                MessageToast.show("No file selected.");
                return;
            }

            this._loadXLSXLibrary().then((XLSX) => {
                const reader = new FileReader();
                reader.onload = (e) => {
                    try {
                        const data = new Uint8Array(e.target.result);
                        const workbook = XLSX.read(data, { type: 'array' });
                        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
                        const json = XLSX.utils.sheet_to_json(worksheet, { raw: false, defval: "" });

                        if (!json || json.length === 0) {
                            MessageToast.show("The file is empty or could not be parsed.");
                            return;
                        }

                        this._openTicketImportMappingDialogForProject(Object.keys(json[0]));
                    } catch (error) {
                        sap.m.MessageBox.error("Error reading file. Ensure it's a valid Excel or CSV file.");
                        console.error("Ticket import mapping parse error:", error);
                    }
                };
                reader.readAsArrayBuffer(oFile);
            }).catch(err => {
                MessageToast.show("Parsing library load failed.");
                console.error(err);
            });
        },

        formatTicketImportMappingStatus: function (oMapping) {
            const bAny = !!oMapping && this._TICKET_IMPORT_FIELDS.some((oField) => !!oMapping[oField.key]);
            return bAny
                ? "Column mapping configured for this project."
                : "No column mapping configured yet — required before tickets can be imported for this project.";
        },

        formatTicketImportMappingButtonText: function (oMapping) {
            const bAny = !!oMapping && this._TICKET_IMPORT_FIELDS.some((oField) => !!oMapping[oField.key]);
            return bAny ? "Edit Template" : "Upload Sample File";
        },

        // Once a mapping is already saved for this project, editing it should just re-open the
        // mapping dialog on the already-mapped column names — forcing a fresh sample-file upload
        // just to tweak an existing mapping was the friction being fixed here. Only projects with
        // no mapping yet go through the upload-a-sample-file flow.
        onEditOrUploadProjectTicketMapping: function () {
            const oModel = this.getView().getModel();
            const oDraft = oModel.getProperty("/newProject/ticketImportMapping") || {};
            const bHasMapping = this._TICKET_IMPORT_FIELDS.some((oField) => !!oDraft[oField.key]);

            if (bHasMapping) {
                const aHeaders = this._TICKET_IMPORT_FIELDS.map((oField) => oDraft[oField.key]).filter(Boolean);
                this._openTicketImportMappingDialogForProject(aHeaders);
            } else {
                this.onUploadProjectTicketMapping();
            }
        },

        // Upserts a project's header mapping into TicketImportTemplates. Called from onSaveProject with
        // the /newProject draft (see _openTicketImportMappingDialogForProject for how that draft is built).
        _saveTicketImportMapping: function (oODataModel, sProjectId, oMapping) {
            const oModel = this.getView().getModel();
            const aTicketImportTemplates = oModel.getProperty("/ticketImportTemplates") || [];
            const oExisting = aTicketImportTemplates.find(t => t.project_ID === sProjectId);

            const oHeaders = {};
            this._TICKET_IMPORT_FIELDS.forEach((oField) => {
                oHeaders[oField.headerField] = oMapping[oField.key] || "";
            });

            if (oExisting) {
                const oCtx = oODataModel.bindContext("/TicketImportTemplates(" + oExisting.ID + ")").getBoundContext();
                Object.keys(oHeaders).forEach((sKey) => oCtx.setProperty(sKey, oHeaders[sKey]));
                Object.assign(oExisting, oHeaders);
            } else {
                this._createEntry(oODataModel, "/TicketImportTemplates", Object.assign({ project_ID: sProjectId }, oHeaders));
                aTicketImportTemplates.push(Object.assign({ project_ID: sProjectId }, oHeaders));
                oModel.setProperty("/ticketImportTemplates", aTicketImportTemplates);
            }
        },

        // Resolves a raw name from an import file to a resource: first by exact-ish name match
        // against known resources, falling back to the user's picks from the discrepancy-resolution
        // dialog (mResolvedNames: lowercased-trimmed name -> resourceId) for names that didn't match.
        _resolveImportResource: function (sName, aResources, mResolvedNames) {
            if (!sName) return null;
            const sKey = sName.toLowerCase().trim();
            const oDirectMatch = aResources.find(r => r.name && r.name.toLowerCase().trim() === sKey);
            if (oDirectMatch) return oDirectMatch;
            const sResolvedId = mResolvedNames ? mResolvedNames[sKey] : null;
            return sResolvedId ? aResources.find(r => r.id === sResolvedId) || null : null;
        },

        _processImportedTickets: async function (dataArray, oMapping, mResolvedNames) {
            const oModel = this.getView().getModel();
            const aProjects = oModel.getProperty("/projects") || [];
            const aResources = oModel.getProperty("/resources") || [];
            const oODataModel = this._getODataModel();

            const sProjectId = oModel.getProperty("/ticketsSelectedProjectId");
            const oProject = aProjects.find(p => p.id === sProjectId);
            if (!oProject) {
                MessageToast.show("Please select a project to import tickets into first.");
                return;
            }

            let iCount = 0;
            let iSkipped = 0;

            for (const row of dataArray) {
                // Pull each field from the user-confirmed header mapping
                const dateRaw = this._getMappedValue(row, oMapping.date);
                const module = this._getMappedValue(row, oMapping.module);
                const ticketNo = this._getMappedValue(row, oMapping.ticketNo);
                const desc = this._getMappedValue(row, oMapping.description);
                const resourceStr = this._getMappedValue(row, oMapping.resource);
                const onBehalfStr = this._getMappedValue(row, oMapping.onBehalfOf);
                const hoursRaw = this._getMappedValue(row, oMapping.hours);
                const priorityRaw = this._getMappedValue(row, oMapping.priority);
                const statusRaw = this._getMappedValue(row, oMapping.status);

                if (ticketNo || desc) {
                    const matchedRes = this._resolveImportResource(resourceStr, aResources, mResolvedNames);
                    const matchedBehalf = this._resolveImportResource(onBehalfStr, aResources, mResolvedNames);

                    let ticketStatus = "Not Started";
                    if (statusRaw) {
                        const s = statusRaw.toLowerCase();
                        if (s.includes("progress") || s.includes("active") || s.includes("working")) ticketStatus = "Working";
                        else if (s.includes("clos") || s.includes("resolv") || s.includes("complet") || s.includes("done")) ticketStatus = "Completed";
                        else if (s.includes("pend") || s.includes("hold") || s.includes("paus")) ticketStatus = "Paused";
                    }

                    let ticketPriority = "Medium";
                    if (priorityRaw) {
                        const p = priorityRaw.toLowerCase();
                        if (p.includes("high") || p.includes("critical") || p.includes("urgent")) ticketPriority = "High";
                        else if (p.includes("low") || p.includes("minor")) ticketPriority = "Low";
                        else ticketPriority = "Medium";
                    }

                    const iHours = parseInt(hoursRaw, 10) || 0;

                    this._createEntry(oODataModel, "/Tickets", {
                        project_ID: oProject.id,
                        date: this._formatDateForOData(dateRaw) || this._formatDateForOData(new Date()),
                        module: (module || "Imported").toString().substring(0, 50),
                        ticketNo: (ticketNo || "TKT-GEN").toString().substring(0, 50),
                        description: desc ? desc.toString().substring(0, 500) : "",
                        resource_ID: matchedRes ? matchedRes.id : null,
                        onBehalfOf_ID: matchedBehalf ? matchedBehalf.id : null,
                        hours: iHours,
                        priority: ticketPriority,
                        status: ticketStatus
                    });
                    iCount++;
                } else {
                    iSkipped++;
                }
            }

            if (iCount > 0) {
                try {
                    // Using $auto group which is defined as a constant
                    await oODataModel.submitBatch(BATCH_GROUP);
                    let sMsg = "Imported " + iCount + " tickets into " + oProject.name + ".";
                    if (iSkipped > 0) sMsg += " Skipped " + iSkipped + " invalid row(s).";
                    MessageToast.show(sMsg);
                    await this._loadBackendData();
                } catch (err) {
                    // See onConfirmImportReconcile for why this reset is needed: a failed "$auto"
                    // request retries forever otherwise, silently blocking every later change.
                    oODataModel.resetChanges(BATCH_GROUP);
                    MessageToast.show("Failed to save imported tickets to database.");
                    console.error("Ticket import OData error", err);
                }
            } else {
                MessageToast.show("No valid tickets found. Please check your column headers (Ticket No, Description, etc.)");
            }
        },

        // ============================================================================
        // SECTION 18. Decimal Formatter
        // ============================================================================
        formatDecimal: function (value) {
            if (value === null || value === undefined) return "0.00";
            return parseFloat(value).toFixed(2);
        }
    });
});
