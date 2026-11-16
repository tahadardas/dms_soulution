import React from 'react';
import { Input, InputProps } from './Input';

export interface MoneyInputProps extends Omit<InputProps, 'type' | 'onChange'> {
    value: number;
    currency?: string;
    onChange: (value: number) => void;
}

export const MoneyInput: React.FC<MoneyInputProps> = ({ value, currency, onChange, className, ...props }) => {
    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const raw = e.target.value.replace(/,/g, '');
        const val = parseFloat(raw);
        onChange(isNaN(val) ? 0 : val);
    };

    return (
        <div className="dms-money-input">
            <Input
                {...props}
                type="number"
                step="any"
                className={`font-financial ${className || ''}`}
                value={value !== undefined && value !== null && !isNaN(value) ? value : ''}
                onChange={handleChange}
                suffix={currency}
            />
        </div>
    );
};
