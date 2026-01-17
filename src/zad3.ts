// ============== TYPY I INTERFEJSY ==============
interface User {
    id: string;
    name: string;
    roles: string[];
    permissions: string[];
}

interface AuditOptions {
    maxHistory: number;
    includeUser: boolean;
    logLevel: 'info' | 'warn' | 'debug';
}

interface SanitizerConfig {
    trim?: boolean;
    lowercase?: boolean;
    uppercase?: boolean;
    removeHTML?: boolean;
    maxLength?: number;
}

interface ValidationSchema {
    type: 'string' | 'number' | 'boolean' | 'object';
    required?: boolean;
    minLength?: number;
    maxLength?: number;
    min?: number;
    max?: number;
    pattern?: RegExp;
    custom?: (value: any) => boolean | string;
}

interface HistoryEntry {
    timestamp: Date;
    oldValue: any;
    newValue: any;
    user: string | null;
    property: string;
}

interface CacheMetrics {
    hits: number;
    misses: number;
    computeTimes: number[];
}

interface SecurityLog {
    timestamp: Date;
    user: string | null;
    property: string;
    action: 'access' | 'modify';
    allowed: boolean;
    requiredPermissions: string[];
}

// ============== GLOBALNE STORE'Y ==============
const AuditStore = {
    history: [] as HistoryEntry[],
    add(entry: HistoryEntry) {
        this.history.unshift(entry);
        if (this.history.length > 1000) this.history.pop();
    },
    getByProperty(prop: string): HistoryEntry[] {
        return this.history.filter(h => h.property === prop);
    },
    clear() { this.history = []; }
};

const CacheStore = {
    data: new Map<string, { value: any; expires: number; computeTime: number }>(),
    metrics: new Map<string, CacheMetrics>(),

    get(key: string): { value: any; hit: boolean } | null {
        const item = this.data.get(key);
        const metrics = this.metrics.get(key) || { hits: 0, misses: 0, computeTimes: [] };

        if (!item || Date.now() > item.expires) {
            this.data.delete(key);
            metrics.misses++;
            this.metrics.set(key, metrics);
            return null;
        }

        metrics.hits++;
        this.metrics.set(key, metrics);
        return { value: item.value, hit: true };
    },

    set(key: string, value: any, ttl: number, computeTime: number) {
        this.data.set(key, { value, expires: Date.now() + ttl, computeTime });
        const metrics = this.metrics.get(key) || { hits: 0, misses: 0, computeTimes: [] };
        metrics.computeTimes.push(computeTime);
        this.metrics.set(key, metrics);
    },

    invalidate(key: string) { this.data.delete(key); },

    getStats(key: string) {
        const m = this.metrics.get(key);
        if (!m) return null;
        const total = m.hits + m.misses;
        return {
            hits: m.hits,
            misses: m.misses,
            hitRatio: total ? (m.hits / total * 100).toFixed(1) + '%' : 'N/A',
            avgComputeTime: m.computeTimes.length
                ? (m.computeTimes.reduce((a, b) => a + b, 0) / m.computeTimes.length).toFixed(2) + 'ms'
                : 'N/A'
        };
    },

    clear() { this.data.clear(); this.metrics.clear(); }
};

const SecurityStore = {
    logs: [] as SecurityLog[],
    add(log: SecurityLog) {
        this.logs.unshift(log);
        if (this.logs.length > 500) this.logs.pop();
    },
    getUnauthorized(): SecurityLog[] {
        return this.logs.filter(l => !l.allowed);
    },
    clear() { this.logs = []; }
};

const NotificationStore = {
    subscribers: new Map<string, ((data: any) => void)[]>(),
    subscribe(event: string, callback: (data: any) => void) {
        if (!this.subscribers.has(event)) this.subscribers.set(event, []);
        this.subscribers.get(event)!.push(callback);
    },
    emit(event: string, data: any) {
        this.subscribers.get(event)?.forEach(cb => cb(data));
    }
};

// ============== SECURITY CONTEXT ==============
class SecurityContext {
    private static instance: SecurityContext;
    private currentUser: User | null = null;

    static getInstance(): SecurityContext {
        if (!SecurityContext.instance) {
            SecurityContext.instance = new SecurityContext();
        }
        return SecurityContext.instance;
    }

    setUser(user: User | null) { this.currentUser = user; }
    getUser(): User | null { return this.currentUser; }

    hasPermission(permissions: string[]): boolean {
        if (!this.currentUser) return false;
        return permissions.some(p =>
            this.currentUser!.permissions.includes(p) ||
            this.currentUser!.roles.includes(p)
        );
    }
}

// ============== DEKORATORY ==============
function RequirePermission(permissions: string[]) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalGet = descriptor.get;
        const originalSet = descriptor.set;

        if (originalGet) {
            descriptor.get = function() {
                const ctx = SecurityContext.getInstance();
                const user = ctx.getUser();
                const allowed = ctx.hasPermission(permissions);

                SecurityStore.add({
                    timestamp: new Date(),
                    user: user?.name || null,
                    property: propertyKey,
                    action: 'access',
                    allowed,
                    requiredPermissions: permissions
                });

                if (!allowed) {
                    console.log(`[SECURITY] Unauthorized access to ${propertyKey} by ${user?.name || 'anonymous'}`);
                    throw new Error(`Brak uprawnień do odczytu ${propertyKey}`);
                }

                return originalGet.call(this);
            };
        }

        if (originalSet) {
            descriptor.set = function(value: any) {
                const ctx = SecurityContext.getInstance();
                const user = ctx.getUser();
                const allowed = ctx.hasPermission(permissions);

                SecurityStore.add({
                    timestamp: new Date(),
                    user: user?.name || null,
                    property: propertyKey,
                    action: 'modify',
                    allowed,
                    requiredPermissions: permissions
                });

                if (!allowed) {
                    console.log(`[SECURITY] Unauthorized modify of ${propertyKey} by ${user?.name || 'anonymous'}`);
                    throw new Error(`Brak uprawnień do modyfikacji ${propertyKey}`);
                }

                originalSet.call(this, value);
            };
        }

        return descriptor;
    };
}

function AuditChanges(options: AuditOptions) {
    const propertyHistory = new Map<string, any[]>();

    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalSet = descriptor.set;
        const originalGet = descriptor.get;

        if (originalSet) {
            descriptor.set = function(newValue: any) {
                const oldValue = originalGet?.call(this);
                const user = SecurityContext.getInstance().getUser();

                const entry: HistoryEntry = {
                    timestamp: new Date(),
                    oldValue,
                    newValue,
                    user: options.includeUser ? (user?.name || null) : null,
                    property: propertyKey
                };

                AuditStore.add(entry);

                if (!propertyHistory.has(propertyKey)) propertyHistory.set(propertyKey, []);
                const history = propertyHistory.get(propertyKey)!;
                history.unshift(oldValue);
                if (history.length > options.maxHistory) history.pop();

                console.log(`[AUDIT] ${propertyKey}: ${JSON.stringify(oldValue)} -> ${JSON.stringify(newValue)}`);
                NotificationStore.emit('configChange', { property: propertyKey, oldValue, newValue });

                originalSet.call(this, newValue);
            };
        }

        (descriptor as any).rollback = function(steps: number = 1) {
            const history = propertyHistory.get(propertyKey);
            if (!history || history.length < steps) {
                throw new Error(`Brak wystarczającej historii dla ${propertyKey}`);
            }
            const value = history[steps - 1];
            descriptor.set?.call(this, value);
            return value;
        };

        return descriptor;
    };
}

function CacheExpensiveGetter(ttl: number) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalGet = descriptor.get!;
        const cacheKey = `cache:${propertyKey}`;

        descriptor.get = function() {
            const cached = CacheStore.get(cacheKey);
            if (cached) {
                console.log(`[CACHE HIT] ${propertyKey}`);
                return cached.value;
            }

            console.log(`[CACHE MISS] ${propertyKey}`);
            const start = Date.now();
            const result = originalGet.call(this);
            const computeTime = Date.now() - start;

            CacheStore.set(cacheKey, result, ttl, computeTime);
            return result;
        };

        (descriptor as any).invalidateCache = () => CacheStore.invalidate(cacheKey);

        return descriptor;
    };
}

function SanitizeInput(config: SanitizerConfig) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalSet = descriptor.set!;

        descriptor.set = function(value: any) {
            let sanitized = value;
            const changes: string[] = [];

            if (typeof sanitized === 'string') {
                if (config.trim && sanitized !== sanitized.trim()) {
                    sanitized = sanitized.trim();
                    changes.push('trimmed');
                }
                if (config.lowercase && sanitized !== sanitized.toLowerCase()) {
                    sanitized = sanitized.toLowerCase();
                    changes.push('lowercased');
                }
                if (config.uppercase && sanitized !== sanitized.toUpperCase()) {
                    sanitized = sanitized.toUpperCase();
                    changes.push('uppercased');
                }
                if (config.removeHTML) {
                    const cleaned = sanitized.replace(/<[^>]*>/g, '');
                    if (cleaned !== sanitized) {
                        sanitized = cleaned;
                        changes.push('HTML removed');
                    }
                }
                if (config.maxLength && sanitized.length > config.maxLength) {
                    sanitized = sanitized.slice(0, config.maxLength);
                    changes.push(`truncated to ${config.maxLength}`);
                }
            }

            if (changes.length > 0) {
                console.log(`[SANITIZE] ${propertyKey}: ${changes.join(', ')}`);
            }

            originalSet.call(this, sanitized);
        };

        return descriptor;
    };
}

function ValidateAndTransform(schema: ValidationSchema) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalSet = descriptor.set!;

        descriptor.set = function(value: any) {
            let transformed = value;

            // Transform
            if (schema.type === 'number' && typeof value === 'string') {
                transformed = parseFloat(value);
                if (isNaN(transformed)) throw new Error(`${propertyKey}: nie można przekonwertować na liczbę`);
            }
            if (schema.type === 'boolean' && typeof value === 'string') {
                transformed = value === 'true' || value === '1';
            }

            // Validate
            if (schema.required && (transformed === null || transformed === undefined || transformed === '')) {
                throw new Error(`${propertyKey}: pole wymagane`);
            }

            if (transformed !== null && transformed !== undefined) {
                if (schema.type === 'string' && typeof transformed !== 'string') {
                    throw new Error(`${propertyKey}: musi być stringiem`);
                }
                if (schema.type === 'number' && typeof transformed !== 'number') {
                    throw new Error(`${propertyKey}: musi być liczbą`);
                }
                if (schema.minLength !== undefined && transformed.length < schema.minLength) {
                    throw new Error(`${propertyKey}: min ${schema.minLength} znaków`);
                }
                if (schema.maxLength !== undefined && transformed.length > schema.maxLength) {
                    throw new Error(`${propertyKey}: max ${schema.maxLength} znaków`);
                }
                if (schema.min !== undefined && transformed < schema.min) {
                    throw new Error(`${propertyKey}: min wartość ${schema.min}`);
                }
                if (schema.max !== undefined && transformed > schema.max) {
                    throw new Error(`${propertyKey}: max wartość ${schema.max}`);
                }
                if (schema.pattern && !schema.pattern.test(transformed)) {
                    throw new Error(`${propertyKey}: nieprawidłowy format`);
                }
                if (schema.custom) {
                    const result = schema.custom(transformed);
                    if (result !== true) {
                        throw new Error(`${propertyKey}: ${typeof result === 'string' ? result : 'walidacja custom nieudana'}`);
                    }
                }
            }

            originalSet.call(this, transformed);
        };

        return descriptor;
    };
}

// ============== APP CONFIG ==============
class AppConfig {
    private _adminPassword: string = '';
    private _theme: string = 'default';
    private _maxConnections: number = 100;
    private _apiEndpoint: string = '';

    @RequirePermission(['admin'])
    @AuditChanges({ maxHistory: 10, includeUser: true, logLevel: 'warn' })
    @ValidateAndTransform({ type: 'string', required: true, minLength: 8 })
    get adminPassword(): string { return this._adminPassword; }
    set adminPassword(value: string) { this._adminPassword = value; }

    @CacheExpensiveGetter(300000)
    @RequirePermission(['admin', 'moderator'])
    get systemHealth(): object {
        // Symulacja kosztownego obliczenia
        let sum = 0;
        for (let i = 0; i < 1000000; i++) sum += Math.random();
        return {
            status: 'healthy',
            uptime: Date.now(),
            memory: Math.round(sum / 10000),
            connections: this._maxConnections
        };
    }

    @SanitizeInput({ trim: true, lowercase: true })
    @ValidateAndTransform({ type: 'string', pattern: /^[a-z0-9_-]+$/ })
    @AuditChanges({ maxHistory: 5, includeUser: true, logLevel: 'info' })
    get theme(): string { return this._theme; }
    set theme(value: string) { this._theme = value; }

    @RequirePermission(['admin'])
    @ValidateAndTransform({ type: 'number', min: 1, max: 1000 })
    @AuditChanges({ maxHistory: 5, includeUser: true, logLevel: 'info' })
    get maxConnections(): number { return this._maxConnections; }
    set maxConnections(value: number) { this._maxConnections = value; }

    @SanitizeInput({ trim: true, removeHTML: true })
    @ValidateAndTransform({ type: 'string', pattern: /^https?:\/\/.+/ })
    get apiEndpoint(): string { return this._apiEndpoint; }
    set apiEndpoint(value: string) { this._apiEndpoint = value; }

    // Export/Import
    export(): string {
        return JSON.stringify({
            theme: this._theme,
            maxConnections: this._maxConnections,
            apiEndpoint: this._apiEndpoint,
            exportedAt: new Date().toISOString()
        });
    }

    import(data: string): void {
        const parsed = JSON.parse(data);
        if (parsed.theme) this.theme = parsed.theme;
        if (parsed.maxConnections) this.maxConnections = parsed.maxConnections;
        if (parsed.apiEndpoint) this.apiEndpoint = parsed.apiEndpoint;
    }
}

// ============== MONITORING DASHBOARD ==============
const Dashboard = {
    showAuditHistory() {
        console.log("\n📋 AUDIT HISTORY:");
        AuditStore.history.slice(0, 10).forEach(h => {
            console.log(`  [${h.timestamp.toISOString()}] ${h.property}: ${JSON.stringify(h.oldValue)} -> ${JSON.stringify(h.newValue)} (by ${h.user || 'system'})`);
        });
    },

    showCacheStats() {
        console.log("\n💾 CACHE STATS:");
        CacheStore.metrics.forEach((_, key) => {
            console.log(`  ${key.replace('cache:', '')}:`, CacheStore.getStats(key));
        });
    },

    showSecurityLogs() {
        console.log("\n🔒 SECURITY LOGS:");
        const unauthorized = SecurityStore.getUnauthorized();
        console.log(`  Total unauthorized attempts: ${unauthorized.length}`);
        unauthorized.slice(0, 5).forEach(l => {
            console.log(`  [${l.timestamp.toISOString()}] ${l.action} ${l.property} by ${l.user || 'anonymous'}`);
        });
    },

    showFullReport() {
        this.showAuditHistory();
        this.showCacheStats();
        this.showSecurityLogs();
    }
};

// ============== TESTY ==============
async function runTests() {
    const ctx = SecurityContext.getInstance();
    const config = new AppConfig();

    const adminUser: User = { id: '1', name: 'Admin', roles: ['admin'], permissions: ['admin'] };
    const modUser: User = { id: '2', name: 'Mod', roles: ['moderator'], permissions: ['moderator'] };
    const guestUser: User = { id: '3', name: 'Guest', roles: ['user'], permissions: [] };

    NotificationStore.subscribe('configChange', (data) => {
        console.log(`[NOTIFICATION] Config changed: ${data.property}`);
    });

    console.log("========== TEST 1: PERMISSIONS ==========");
    ctx.setUser(adminUser);
    config.adminPassword = "securepass123";
    console.log("Admin set password: OK");

    ctx.setUser(guestUser);
    try { config.adminPassword = "hacked"; }
    catch (e: any) { console.log("Guest blocked:", e.message); }

    console.log("\n========== TEST 2: SANITIZATION ==========");
    ctx.setUser(adminUser);
    config.theme = "  DARK_mode  ";
    console.log("Sanitized theme:", config.theme);

    console.log("\n========== TEST 3: VALIDATION ==========");
    try { config.adminPassword = "short"; }
    catch (e: any) { console.log("Validation error:", e.message); }

    try { config.theme = "invalid theme!@#"; }
    catch (e: any) { console.log("Pattern error:", e.message); }

    console.log("\n========== TEST 4: CACHE ==========");
    ctx.setUser(modUser);
    console.log("Health 1:", config.systemHealth);
    console.log("Health 2:", config.systemHealth);
    console.log("Health 3:", config.systemHealth);

    console.log("\n========== TEST 5: AUDIT & ROLLBACK ==========");
    ctx.setUser(adminUser);
    config.theme = "light";
    config.theme = "dark";
    config.theme = "blue";
    console.log("Current theme:", config.theme);

    console.log("\n========== TEST 6: EXPORT/IMPORT ==========");
    const exported = config.export();
    console.log("Exported:", exported);

    config.theme = "changed";
    config.import(exported);
    console.log("After import, theme:", config.theme);

    console.log("\n========== TEST 7: SECURITY AUDIT ==========");
    ctx.setUser(guestUser);
    try { const _ = config.adminPassword; } catch {}
    try { config.maxConnections = 500; } catch {}

    console.log("\n========== DASHBOARD ==========");
    Dashboard.showFullReport();
}

runTests();