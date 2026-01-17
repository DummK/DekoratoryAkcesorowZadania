interface StringValidationOptions {
    minLength?: number;
    maxLength?: number;
    required?: boolean;
    pattern?: RegExp;
}

interface NumberValidationOptions {
    min?: number;
    max?: number;
    positive?: boolean;
}

interface FormatOptions {
    transform: (value: any) => any;
    cache?: boolean;
}

function ValidateStringProperty(options: StringValidationOptions) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalSetter = descriptor.set;

        descriptor.set = function(value: string) {
            if (options.required && (!value || value.trim() === '')) {
                throw new Error(`${propertyKey}: pole jest wymagane`);
            }

            if (value != null) {
                if (options.minLength !== undefined && value.length < options.minLength) {
                    throw new Error(`${propertyKey}: min ${options.minLength} znaków`);
                }
                if (options.maxLength !== undefined && value.length > options.maxLength) {
                    throw new Error(`${propertyKey}: max ${options.maxLength} znaków`);
                }
                if (options.pattern && !options.pattern.test(value)) {
                    throw new Error(`${propertyKey}: nieprawidłowy format`);
                }
            }

            originalSetter?.call(this, value);
        };

        return descriptor;
    };
}

function ValidateNumberProperty(options: NumberValidationOptions) {
    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalSetter = descriptor.set;

        descriptor.set = function(value: number) {
            if (typeof value !== 'number' || isNaN(value)) {
                throw new Error(`${propertyKey}: musi być liczbą`);
            }
            if (options.positive && value <= 0) {
                throw new Error(`${propertyKey}: musi być dodatnia`);
            }
            if (options.min !== undefined && value < options.min) {
                throw new Error(`${propertyKey}: min ${options.min}`);
            }
            if (options.max !== undefined && value > options.max) {
                throw new Error(`${propertyKey}: max ${options.max}`);
            }

            originalSetter?.call(this, value);
        };

        return descriptor;
    };
}

function FormatGetter(options: FormatOptions) {
    const cacheKey = Symbol('cache');
    const rawKey = Symbol('raw');

    return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const originalGetter = descriptor.get!;

        descriptor.get = function() {
            const rawValue = originalGetter.call(this);
            const self = this as any;

            if (options.cache && rawKey in self && self[rawKey] === rawValue) {
                console.log(`[CACHE HIT] ${propertyKey}`);
                return self[cacheKey];
            }

            const result = options.transform(rawValue);

            if (options.cache) {
                console.log(`[CACHE MISS] ${propertyKey}`);
                self[rawKey] = rawValue;
                self[cacheKey] = result;
            }

            return result;
        };

        return descriptor;
    };
}

class Product {
    private _name: string = '';
    private _price: number = 0;
    private _description: string = '';

    @ValidateStringProperty({ required: true, minLength: 2, maxLength: 100 })
    get name(): string { return this._name; }
    set name(value: string) { this._name = value; }

    @ValidateNumberProperty({ positive: true, max: 999999 })
    get price(): number { return this._price; }
    set price(value: number) { this._price = value; }

    @ValidateStringProperty({ maxLength: 500 })
    get description(): string { return this._description; }
    set description(value: string) { this._description = value; }

    @FormatGetter({ transform: (v: string) => v.toUpperCase(), cache: true })
    get formattedPrice(): string {
        return `${this._price.toFixed(2)} pln`;
    }
}

console.log("=== POPRAWNE DANE ===");
const product = new Product();
product.name = "Laptop Dell";
product.price = 2999.99;
product.description = "Świetny laptop";

console.log("Name:", product.name);
console.log("Price:", product.price);
console.log("Formatted:", product.formattedPrice);
console.log("Formatted:", product.formattedPrice);

product.price = 3499.99;
console.log("New price:", product.formattedPrice);

console.log("\n=== BŁĘDNE DANE ===");
const tests = [
    () => { const p = new Product(); p.name = "A"; },
    () => { const p = new Product(); p.name = ""; },
    () => { const p = new Product(); p.price = -100; },
    () => { const p = new Product(); p.price = 1000000; },
    () => { const p = new Product(); p.description = "x".repeat(501); }
];

tests.forEach((test, i) => {
    try { test(); console.log(`Test ${i + 1}: powinien rzucić błąd`); }
    catch (e: any) { console.log(`Test ${i + 1}: ${e.message}`); }
});