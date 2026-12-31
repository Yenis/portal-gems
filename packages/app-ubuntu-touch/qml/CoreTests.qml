import QtQuick 2.12
import "js/coretests.js" as Tests

// packages/core's own tests in this engine. Only in builds made with
// `node js/build.mjs --tests`.
Item {
    function run(report, which) {
        var slow = function(name) { return name.indexOf("-model.test.ts") >= 0; };
        Tests.CoreTests.connect(host);
        return Tests.CoreTests.runAll(report, function(name) {
            if (which === "models" || which === "rest")
                return (which === "models") === slow(name);
            return !which || name.indexOf(which) === 0;
        });
    }
}
