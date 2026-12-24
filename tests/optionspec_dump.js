// Prints lib/optionspec.js for tests/test_optionspec.py.
import {OPTION_SPEC, WIDGET_TYPES} from '../gnome-extension/lib/optionspec.js';

print(JSON.stringify({spec: OPTION_SPEC, types: WIDGET_TYPES}));
