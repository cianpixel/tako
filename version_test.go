package tako

import "testing"

func TestReadVersion(t *testing.T) {
	for _, version := range []string{"0.1.0", "1.2.3", "65535.0.65535"} {
		t.Run(version, func(t *testing.T) {
			got, err := readVersion([]byte(`{"version":"` + version + `","devEngines":{"runtime":{"version":"26.14.0"}}}`))
			if err != nil || got != version {
				t.Fatalf("got %q, %v; want %q", got, err, version)
			}
		})
	}
	for _, data := range []string{
		`{}`, `invalid`, `{"version":123}`, `{"version":""}`,
		`{"version":"1.2"}`, `{"version":"1.2.3.4"}`,
		`{"version":"1.2.3-beta"}`, `{"version":"65536.0.0"}`,
		`{"version":"01.2.3"}`, `{"version":"+1.2.3"}`,
	} {
		if _, err := readVersion([]byte(data)); err == nil {
			t.Errorf("accepted invalid package metadata %s", data)
		}
	}
}
