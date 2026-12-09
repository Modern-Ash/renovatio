package org.modernash.renovatio.api.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import org.junit.jupiter.api.Test;
import org.modernash.renovatio.api.entity.ProjectEntity;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(properties = "renovatio.workbench.dev-no-auth-enabled=true")
@AutoConfigureMockMvc
class SQLiteBusyRecoveryApiTest {
    private static final Path DATABASE = temporaryDatabase();
    @Autowired MockMvc mvc;
    @Autowired ProjectRepository projects;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry properties) {
        properties.add("spring.datasource.url", () -> "jdbc:sqlite:" + DATABASE);
    }

    @Test
    void externalConnectionLockReturnsRetryableProblemAndReadRecovers() throws Exception {
        String projectId = projects.save(ProjectEntity.builder()
                .name("Lock recovery")
                .workspacePath(Files.createTempDirectory("renovatio-lock-workspace-").toString())
                .branch("main")
                .build()).getId();

        try (Connection external = DriverManager.getConnection("jdbc:sqlite:" + DATABASE);
             Statement statement = external.createStatement()) {
            statement.execute("BEGIN EXCLUSIVE");
            mvc.perform(get("/api/projects/{projectId}/workbench/context", projectId)
                            .header(HttpHeaders.ORIGIN, "http://127.0.0.1:3000"))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(header().string("Retry-After", "2"))
                    .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://127.0.0.1:3000"))
                    .andExpect(jsonPath("$.code").value("SQLITE_BUSY"))
                    .andExpect(jsonPath("$.message").value("The project database is temporarily busy. Retry after the other process releases it."));
            statement.execute("ROLLBACK");
        }

        mvc.perform(get("/api/projects/{projectId}/workbench/context", projectId))
                .andExpect(status().isOk());
    }

    private static Path temporaryDatabase() {
        try { return Files.createTempFile("renovatio-lock-api-", ".db"); }
        catch (Exception exception) { throw new IllegalStateException(exception); }
    }
}
