import React from 'react';

export interface FormFieldProps {
    label?: string;
    error?: string;
    required?: boolean;
    children: React.ReactNode;
    className?: string;
}

interface ControlAssignment {
    id: string;
    errorId?: string;
    assigned: boolean;
}

const CONTROL_ELEMENTS = new Set(['input', 'select', 'textarea']);
const CONTROL_COMPONENTS = new Set(['input', 'select', 'textarea']);

const isFormControl = (node: React.ReactElement): boolean => {
    if (typeof node.type === 'string') return CONTROL_ELEMENTS.has(node.type);
    if (typeof node.type === 'function' || typeof node.type === 'object') {
        const type = node.type as { displayName?: string; name?: string };
        return CONTROL_COMPONENTS.has((type.displayName || type.name || '').toLowerCase());
    }
    return false;
};

const assignControlProps = (node: React.ReactNode, state: ControlAssignment): React.ReactNode => {
    if (state.assigned || node === null || node === undefined || typeof node === 'boolean') return node;
    if (Array.isArray(node)) return node.map(child => assignControlProps(child, state));
    if (!React.isValidElement(node)) return node;

    const element = node as React.ReactElement<Record<string, unknown>>;
    if (isFormControl(element)) {
        state.assigned = true;
        state.id = String(element.props.id || state.id);
        const describedBy = element.props['aria-describedby'];
        return React.cloneElement(element, {
            id: state.id,
            ...(state.errorId
                ? {
                    'aria-invalid': element.props['aria-invalid'] ?? true,
                    'aria-describedby': [describedBy, state.errorId].filter(Boolean).join(' '),
                }
                : {}),
        });
    }

    if (element.type === React.Fragment || typeof element.type === 'string') {
        const children = element.props.children as React.ReactNode;
        if (children === undefined) return element;
        const mapped = React.Children.map(children, child => assignControlProps(child, state));
        return React.cloneElement(element, {}, ...(mapped ?? []));
    }

    return element;
};

export const FormField: React.FC<FormFieldProps> = ({ label, error, required, children, className = '' }) => {
    const fieldId = React.useId();
    const state: ControlAssignment = {
        id: `${fieldId}-control`,
        errorId: error ? `${fieldId}-error` : undefined,
        assigned: false,
    };
    const content = assignControlProps(children, state);

    return (
        <div className={`dms-form-field ${error ? 'dms-form-field--error' : ''} ${className}`}>
            {label && (
                <label className="dms-form-field__label" htmlFor={state.assigned ? state.id : undefined}>
                    {label} {required && <span className="dms-form-field__required">*</span>}
                </label>
            )}
            <div className="dms-form-field__content">
                {content}
            </div>
            {error && <span className="dms-form-field__error-text" id={state.errorId}>{error}</span>}
        </div>
    );
};