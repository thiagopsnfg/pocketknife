import {transform} from "@/i18n/commons";

export default {
    exam: ({pluralize = false, capitalize = false} = {}) => transform("exam", [{pluralize, value: "exams"}, {capitalize}]),
    lesson: ({capitalize = false} = {}) => transform("lesson", [{capitalize}]),
    "no.selected": ({entity = "", capitalize = false} = {}) => transform(`no ${entity} selected`, [{capitalize}]),
    "entity.add": ({entity, capitalize = false} = {}) => transform(`add ${entity}`, [{capitalize}]),
};
