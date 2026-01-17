function RoundToDecimalPlaces(places: number = 2) {
    return (target: any, propertyName: string, descriptor: PropertyDescriptor) => {
        const original = descriptor.get;

        if(!original) {
            console.log("Podana metoda nie jest getterem")
            return
        }

        descriptor.get = function() {
            try {
                const result = original.call(this)

                if(typeof result === 'number') {
                    return result.toFixed(places)
                }
                else {
                    console.log("Błędny typ danych")
                    return undefined
                }
            }
            catch(error) {
                console.error(error)
                return undefined
            }
        }

    }
}



class Temperature {
    private _celsius: number = 0;

    @RoundToDecimalPlaces()
    get celsius(): number {
        return this._celsius;
    }

    set celsius(value: number) {
        this._celsius = value;
    }

    @RoundToDecimalPlaces(4)
    get fahrenheit(): number {
        return (this._celsius * 9/5) + 32;
    }

    set fahrenheit(value: number) {
        this._celsius = (value - 32) * 5/9;
    }
}

const t = new Temperature();

t.celsius = 10.2454342523;
console.log(t.fahrenheit);
console.log(t.celsius);
